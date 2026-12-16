/**
 * Authoritative transactional transition command for one or many stock
 * allocations (`check_out`, `return`, `mark_lost`, `cancel`).
 */

import { pick } from "@std/collections/pick";
import { logActivities } from "#db/activity-log.ts";
import { resultRows, type TxScope, withTransaction } from "#db/client.ts";
import { readBatchOn } from "#db/read.ts";
import { recordsOf } from "#db/record-table.ts";
import { among } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import type { RowsStatement } from "#db/sql.ts";
import { ALLOCATION_ROW_COLS } from "#db/stock/allocations/guards.ts";
import { checkedOutMapOf } from "#db/stock/allocations/on-hand.ts";
import {
  type PlanItemSyncsError,
  type PlannedItemSync,
  planItemSyncsOn,
} from "#db/stock/allocations/transition-sync.ts";
import type { StockAllocation } from "#db/stock/allocations/writes.ts";
import { capacityReads } from "#db/stock/query.ts";
import {
  movementStatementsFor,
  plaintextStockItemEntries,
  sameRevisionAndStatus,
  writtenBatchOn,
} from "#db/stock/tx-writes.ts";
import { byId, mapNotNullish, sumByKey } from "#fp";
import { t } from "#i18n";
import { addDays } from "#shared/dates.ts";
import { nowIso } from "#shared/now.ts";
import { firstOf } from "#shared/required-value.ts";
import {
  errorResult,
  okResult,
  type Result,
  requireSuccess,
} from "#shared/result.ts";
import {
  findReturnLocationOverloads,
  type ReturnLocationOverload,
} from "#shared/stock/allocations/return-overload.ts";
import type {
  AllocationTransitionTarget,
  StockAllocationWarning,
} from "#shared/stock/allocations/wire.ts";
import {
  type DeliveryAllocationEvent,
  STOCK_ALLOCATION_MACHINE,
  type StockAllocationEvent,
} from "#shared/stock/machines.ts";
import type { StoredStatus } from "#shared/stock/status-machine.ts";
import {
  type DateString,
  parseDateStringOrThrow,
} from "#shared/validation/date-string.ts";

const allocTable = tables.stock_allocations;
const allocRecords = recordsOf(allocTable);

/** Scopes delivery-driver run-sheet transitions to their assigned agents and
 *  visible calendar date. */
type DeliveryTransitionScope = {
  readonly userId: number;
  readonly date: DateString;
};

export type TransitionAllocationsInput = (
  | {
      readonly deliveryScope?: undefined;
      readonly event: StockAllocationEvent;
      readonly expectedPreviewToken?: string | undefined;
    }
  | {
      readonly deliveryScope: DeliveryTransitionScope;
      readonly event: DeliveryAllocationEvent;
      readonly expectedPreviewToken?: undefined;
    }
) & {
  readonly targets: readonly AllocationTransitionTarget[];
};

type TransitionAllocationsSuccess = {
  readonly allocations: readonly StockAllocation[];
  readonly locationOverloads: readonly ReturnLocationOverload[];
  readonly warnings: readonly StockAllocationWarning[];
};

type TransitionTargetError =
  | { readonly code: "not_yours" }
  | { readonly code: "notFound" }
  | { readonly code: "refused" }
  | { readonly code: "stale" };

export type TransitionAllocationsError =
  | PlanItemSyncsError
  | TransitionTargetError;

const deliveryOwnsBookingOnDate = (
  line: StoredTransitionTarget,
  scope: { date: DateString; allowedAgentIds: readonly number[] },
  event: DeliveryAllocationEvent,
): boolean => {
  const leg =
    event === "check_out"
      ? { agentId: line.startAgentId, offsetDays: 0, stamp: line.startAt }
      : { agentId: line.endAgentId, offsetDays: -1, stamp: line.endAt };
  if (
    leg.agentId === null ||
    !scope.allowedAgentIds.includes(leg.agentId) ||
    leg.stamp === null
  ) {
    return false;
  }
  const day = parseDateStringOrThrow(leg.stamp.slice(0, 10), "booking date");
  return addDays(day, leg.offsetDays) === scope.date;
};

const transitionTargetsQuery = (targetIds: readonly number[]) =>
  from(allocTable, { listingAttendee: {} })
    .where((alloc) => among(alloc.id, targetIds))
    .select((alloc) => ({
      ...pick(alloc, [...ALLOCATION_ROW_COLS, "listingAttendeeId"]),
      ...pick(alloc.listingAttendee, [
        "attendeeId",
        "endAgentId",
        "endAt",
        "listingId",
        "startAgentId",
        "startAt",
      ]),
    }));

type StoredTransitionTarget =
  ReturnType<typeof transitionTargetsQuery> extends RowsStatement<infer Row>
    ? Row
    : never;

type ValidTransitionTarget = {
  readonly next: StoredStatus<StockAllocation["status"]>;
  readonly stored: StoredTransitionTarget;
  readonly target: AllocationTransitionTarget;
};

const planOneTarget = (
  target: AllocationTransitionTarget,
  storedById: ReadonlyMap<number, StoredTransitionTarget>,
  input: TransitionAllocationsInput,
  allowedAgentIds: readonly number[],
): Result<ValidTransitionTarget, TransitionTargetError> => {
  const stored = storedById.get(target.id);
  if (stored === undefined) {
    return errorResult(
      input.deliveryScope !== undefined
        ? { code: "not_yours" }
        : { code: "notFound" },
    );
  }
  if (
    input.deliveryScope !== undefined &&
    !deliveryOwnsBookingOnDate(
      stored,
      { allowedAgentIds, date: input.deliveryScope.date },
      input.event,
    )
  ) {
    return errorResult({ code: "not_yours" });
  }
  const plan = STOCK_ALLOCATION_MACHINE.plan(stored, {
    event: input.event,
    revision: target.revision,
  });
  if (!plan.ok) {
    return errorResult(
      plan.error === "refused" ? { code: "refused" } : { code: "stale" },
    );
  }
  return okResult({
    next: plan.value,
    stored,
    target,
  });
};

const transitionQuantitiesByItem = sumByKey(
  (target: ValidTransitionTarget) => target.stored.stockItemId,
  (target) => target.stored.quantity,
);

const planTargetsOn = async (
  tx: TxScope,
  input: TransitionAllocationsInput,
  targetIds: readonly number[],
): Promise<Result<readonly ValidTransitionTarget[], TransitionTargetError>> => {
  const [storedTargets, agentRows] = input.deliveryScope
    ? await readBatchOn(tx, [
        transitionTargetsQuery(targetIds),
        from(tables.user_logistics_agents)
          .where({ userId: input.deliveryScope.userId })
          .pick("agentId"),
      ])
    : [
        resultRows(await tx.execute(transitionTargetsQuery(targetIds))),
        [] as { readonly agentId: number }[],
      ];
  const storedById = byId(storedTargets);
  const agentIds = agentRows.map((row) => row.agentId);
  const planned = input.targets.map((target) =>
    planOneTarget(target, storedById, input, agentIds),
  );
  const firstFailure = planned.find((entry) => !entry.ok);
  if (firstFailure !== undefined && !firstFailure.ok) {
    return errorResult(firstFailure.error);
  }
  return okResult(planned.map((entry) => requireSuccess(entry)));
};

const previewExpectationFor = (
  token: string | undefined,
  validTargets: readonly ValidTransitionTarget[],
) => {
  if (token === undefined) return;
  const [{ stored }] = firstOf(
    validTargets,
    "Mark lost preview requires one target",
  );
  return {
    losingAllocationId: stored.id,
    losingRevision: stored.revision,
    token,
  };
};

const returnOverloadsOn = async (
  tx: TxScope,
  quantitiesByItem: ReadonlyMap<number, number>,
  returnedUnitIds: ReadonlySet<number>,
): Promise<readonly ReturnLocationOverload[]> => {
  const [locations, itemsAfter, links, checkedOutRows] = await readBatchOn(
    tx,
    capacityReads(),
  );
  return findReturnLocationOverloads({
    checkedOutAfter: checkedOutMapOf(checkedOutRows),
    itemsAfter,
    links,
    locations,
    returnedByItem: quantitiesByItem,
    returnedUnitIds,
  });
};

const transitionStockAllocationsOn = async (
  tx: TxScope,
  input: TransitionAllocationsInput,
): Promise<
  Result<TransitionAllocationsSuccess, TransitionAllocationsError>
> => {
  const targetIds = input.targets.map((target) => target.id);
  const transitioningIds = new Set(targetIds);
  if (transitioningIds.size < targetIds.length) {
    return errorResult({ code: "stale" });
  }
  const targetsResult = await planTargetsOn(tx, input, targetIds);
  if (!targetsResult.ok) return targetsResult;
  const validTargets = targetsResult.value;
  const quantitiesByItem = transitionQuantitiesByItem(validTargets);
  const expectedLocations = mapNotNullish(
    ({ stored, target }: ValidTransitionTarget) =>
      target.expectedLocationId === undefined
        ? null
        : {
            expectedLocationId: target.expectedLocationId,
            expectedLocationPath: target.expectedLocationPath,
            stockItemId: stored.stockItemId,
          },
  )(validTargets);
  const syncsResult = await planItemSyncsOn(tx, {
    event: input.event,
    expectedLocations,
    expectedPreview: previewExpectationFor(
      input.expectedPreviewToken,
      validTargets,
    ),
    quantitiesByItem,
    transitioningIds,
  });
  if (!syncsResult.ok) return syncsResult;

  const now = nowIso();
  const allocEntries = await Promise.all(
    validTargets.map(async ({ next, stored }) => ({
      id: stored.id,
      statement: await allocRecords.updateStatement(
        stored.id,
        { revision: next.revision, status: next.status, updatedAt: now },
        sameRevisionAndStatus(stored),
      ),
    })),
  );
  const { returnedUnitIds, syncs } = syncsResult.value;
  const allWrites = syncs.flatMap((sync) => sync.writes);
  const warnings = mapNotNullish((sync: PlannedItemSync) => sync.warning)(
    syncs,
  );
  const updatedAllocations = await writtenBatchOn(
    tx,
    allocEntries,
    movementStatementsFor(allWrites, now),
    plaintextStockItemEntries(allWrites),
  );

  const locationOverloads =
    input.event === "return"
      ? await returnOverloadsOn(tx, quantitiesByItem, returnedUnitIds)
      : [];

  const byBooking = Map.groupBy(
    validTargets,
    ({ stored }) => stored.listingAttendeeId,
  );
  const activities = [...byBooking].map(([id, group]) => {
    const [{ stored }] = firstOf(group, "Empty transition activity group");
    return {
      attendeeId: stored.attendeeId,
      listing: stored.listingId,
      message: t("stock.allocation.activity", {
        action: t(`stock.allocation.event.${input.event}`),
        count: group.length,
        id,
      }),
    };
  });
  await logActivities(activities, tx);

  return okResult({
    allocations: updatedAllocations,
    locationOverloads,
    warnings,
  });
};

/** Transition one or many stock allocations through `STOCK_ALLOCATION_MACHINE`
 *  atomically inside one write transaction. Validates all targets before
 *  writing any row. */
export const transitionStockAllocations = (
  input: TransitionAllocationsInput,
): Promise<Result<TransitionAllocationsSuccess, TransitionAllocationsError>> =>
  withTransaction((tx) => transitionStockAllocationsOn(tx, input));
