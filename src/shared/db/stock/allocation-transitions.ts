/**
 * Authoritative transactional transition command for one or many stock
 * allocations (`check_out`, `return`, `mark_lost`, `cancel`).
 */

import { pick } from "@std/collections/pick";
import { logActivities } from "#db/activity-log.ts";
import { resultRows, type TxScope, withTransaction } from "#db/client.ts";
import { readBatchOn } from "#db/read.ts";
import { recordsOf } from "#db/record-table.ts";
import { among, equal } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import type { RowsStatement } from "#db/sql.ts";
import {
  ALLOCATION_ROW_COLS,
  activeAllocationsForItemsQuery,
  activeAllocationsWithWindowsQuery,
  type LiveAllocationItem,
  stockItemsByIdsQuery,
} from "#db/stock/allocation-guards.ts";
import type { StockAllocation } from "#db/stock/allocations.ts";
import {
  movementStatementsFor,
  type PlaintextStockItemWrite,
  plaintextStockItemEntries,
  sameRevisionAndStatus,
  unitStatusWrite,
  writtenBatchOn,
} from "#db/stock/tx-writes.ts";
import { byId, mapNotNullish, requiredMapValue, sumByKey } from "#fp";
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
import { checkOutTransitionRefusal } from "#shared/stock/allocation-checks.ts";
import type {
  AllocationTransitionTarget,
  StockAllocationWarning,
} from "#shared/stock/allocation-wire.ts";
import {
  type ActiveAllocationInterval,
  groupAllocationsByItem,
  peakOverlappingQuantity,
  type StockAllocationFailure,
} from "#shared/stock/allocations.ts";
import {
  type DeliveryAllocationEvent,
  STOCK_ALLOCATION_MACHINE,
  type StockAllocationEvent,
} from "#shared/stock/machines.ts";
import { UNIT_TRACKING_MODE } from "#shared/stock/primitives.ts";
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
    }
  | {
      readonly deliveryScope: DeliveryTransitionScope;
      readonly event: DeliveryAllocationEvent;
    }
) & {
  readonly targets: readonly AllocationTransitionTarget[];
};

type TransitionAllocationsSuccess = {
  readonly allocations: readonly StockAllocation[];
  readonly warnings: readonly StockAllocationWarning[];
};

type TransitionAllocationsError = {
  readonly code: StockAllocationFailure;
};

type TransitionItem = Pick<
  LiveAllocationItem,
  "id" | "quantity" | "revision" | "status" | "trackingMode"
>;

type PlainActiveRow = Pick<
  StockAllocation,
  "id" | "quantity" | "status" | "stockItemId"
>;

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

type PlannedItemSync = {
  readonly warning: StockAllocationWarning | null;
  readonly writes: readonly PlaintextStockItemWrite[];
};

const planUnitSync = (
  item: TransitionItem,
  event: StockAllocationEvent,
  remainingReserved: number,
  sku: string,
): PlannedItemSync | null => {
  if (event === "check_out" && item.status !== "checked_out") {
    return { warning: null, writes: [unitStatusWrite(item, "checked_out")] };
  }
  if (
    event === "cancel" &&
    remainingReserved === 0 &&
    item.status === "reserved"
  ) {
    return { warning: null, writes: [unitStatusWrite(item, "available")] };
  }
  if (event === "return" && item.status === "checked_out") {
    return {
      warning: null,
      writes: [
        unitStatusWrite(item, "available"),
        ...(remainingReserved > 0
          ? [
              unitStatusWrite(
                {
                  id: item.id,
                  revision: item.revision + 1,
                  status: "available",
                },
                "reserved",
              ),
            ]
          : []),
      ],
    };
  }
  if (event === "mark_lost" && item.status === "checked_out") {
    return {
      warning:
        remainingReserved > 0
          ? {
              affectedCount: remainingReserved,
              kind: "unit_future_reservations",
              sku,
            }
          : null,
      writes: [unitStatusWrite(item, "missing")],
    };
  }
  return null;
};

const planBulkLossSync = (
  item: TransitionItem & { readonly sku: string },
  remainingActive: readonly ActiveAllocationInterval[],
  totalQuantity: number,
): PlannedItemSync => {
  const nextQuantity = Math.max(0, item.quantity - totalQuantity);
  const peak = peakOverlappingQuantity(remainingActive, null).peak;
  return {
    warning:
      peak > nextQuantity
        ? {
            affectedCount: peak - nextQuantity,
            kind: "bulk_future_shortage",
            sku: item.sku,
          }
        : null,
    writes: [
      {
        changes: { quantity: nextQuantity, revision: item.revision + 1 },
        guard: (live: Node<"stock_items">) =>
          equal(live.revision, item.revision),
        id: item.id,
      },
    ],
  };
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
};

const planOneTarget = (
  target: AllocationTransitionTarget,
  storedById: ReadonlyMap<number, StoredTransitionTarget>,
  input: TransitionAllocationsInput,
  allowedAgentIds: readonly number[],
): Result<ValidTransitionTarget, StockAllocationFailure> => {
  const stored = storedById.get(target.id);
  if (stored === undefined) {
    return errorResult(
      input.deliveryScope !== undefined ? "not_yours" : "notFound",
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
    return errorResult("not_yours");
  }
  const plan = STOCK_ALLOCATION_MACHINE.plan(stored, {
    event: input.event,
    revision: target.revision,
  });
  return plan.ok ? okResult({ next: plan.value, stored }) : plan;
};

const transitionQuantitiesByItem = sumByKey(
  (target: ValidTransitionTarget) => target.stored.stockItemId,
  (target) => target.stored.quantity,
);

const checkOutRefusalOrNull = (
  quantitiesByItem: ReadonlyMap<number, number>,
  itemsById: ReadonlyMap<number, TransitionItem>,
  activeByItem: ReadonlyMap<number, readonly PlainActiveRow[]>,
): StockAllocationFailure | null => {
  for (const [itemId, allocationQuantity] of quantitiesByItem) {
    const refusal = checkOutTransitionRefusal({
      allocationQuantity,
      existingActive: requiredMapValue(activeByItem, itemId),
      item: requiredMapValue(itemsById, itemId),
    });
    if (refusal !== null) return refusal;
  }
  return null;
};

const remainingReservedCount = (
  rows: readonly {
    readonly id: number;
    readonly status: StockAllocation["status"];
  }[],
  transitioningIds: ReadonlySet<number>,
): number =>
  rows.filter(
    (row) => !transitioningIds.has(row.id) && row.status === "reserved",
  ).length;

const TRANSITION_ITEM_COLS = [
  "id",
  "quantity",
  "revision",
  "status",
  "trackingMode",
] as const;

const readSyncInputsOn = <ItemRow, ActiveRow>(
  tx: TxScope,
  itemsQuery: RowsStatement<ItemRow>,
  activeQuery: RowsStatement<ActiveRow>,
) => readBatchOn(tx, [itemsQuery, activeQuery]);

const planSyncsOn = async (
  tx: TxScope,
  event: StockAllocationEvent,
  validTargets: readonly ValidTransitionTarget[],
  transitioningIds: ReadonlySet<number>,
): Promise<Result<readonly PlannedItemSync[], StockAllocationFailure>> => {
  const quantitiesByItem = transitionQuantitiesByItem(validTargets);
  const itemIds = [...quantitiesByItem.keys()];
  const baseItems = stockItemsByIdsQuery(itemIds);
  if (event === "mark_lost") {
    const [items, activeRows] = await readSyncInputsOn(
      tx,
      baseItems.pick(...TRANSITION_ITEM_COLS, "sku"),
      activeAllocationsWithWindowsQuery(itemIds),
    );
    const activeByItem = groupAllocationsByItem(
      activeRows,
      settingsRead.timezone,
    );
    return okResult(
      mapNotNullish((item: (typeof items)[number]): PlannedItemSync | null => {
        const rows = requiredMapValue(activeByItem, item.id);
        if (item.trackingMode === UNIT_TRACKING_MODE) {
          return planUnitSync(
            item,
            event,
            remainingReservedCount(rows, transitioningIds),
            item.sku,
          );
        }
        return planBulkLossSync(
          item,
          rows.filter((row) => !transitioningIds.has(row.id)),
          requiredMapValue(quantitiesByItem, item.id),
        );
      })(items),
    );
  }
  const [items, activeRows] = await readSyncInputsOn(
    tx,
    baseItems.pick(...TRANSITION_ITEM_COLS),
    activeAllocationsForItemsQuery(itemIds).pick(
      "id",
      "quantity",
      "status",
      "stockItemId",
    ),
  );
  const activeByItem = Map.groupBy(activeRows, (row) => row.stockItemId);
  if (event === "check_out") {
    const refusal = checkOutRefusalOrNull(
      quantitiesByItem,
      byId(items),
      activeByItem,
    );
    if (refusal !== null) return errorResult(refusal);
  }
  return okResult(
    mapNotNullish((item: TransitionItem): PlannedItemSync | null => {
      if (item.trackingMode !== UNIT_TRACKING_MODE) return null;
      const remainingReserved =
        event === "check_out"
          ? 0
          : remainingReservedCount(
              requiredMapValue(activeByItem, item.id),
              transitioningIds,
            );
      return planUnitSync(item, event, remainingReserved, "");
    })(items),
  );
};

const planTargetsOn = async (
  tx: TxScope,
  input: TransitionAllocationsInput,
  targetIds: readonly number[],
): Promise<
  Result<readonly ValidTransitionTarget[], StockAllocationFailure>
> => {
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

const transitionStockAllocationsOn = async (
  tx: TxScope,
  input: TransitionAllocationsInput,
): Promise<Result<TransitionAllocationsSuccess, StockAllocationFailure>> => {
  const targetIds = input.targets.map((target) => target.id);
  const transitioningIds = new Set(targetIds);
  if (transitioningIds.size < targetIds.length) return errorResult("stale");
  const targetsResult = await planTargetsOn(tx, input, targetIds);
  if (!targetsResult.ok) return targetsResult;
  const validTargets = targetsResult.value;
  const syncsResult = await planSyncsOn(
    tx,
    input.event,
    validTargets,
    transitioningIds,
  );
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
  const allWrites = syncsResult.value.flatMap((sync) => sync.writes);
  const warnings = mapNotNullish((sync: PlannedItemSync) => sync.warning)(
    syncsResult.value,
  );
  const updatedAllocations = await writtenBatchOn(
    tx,
    allocEntries,
    movementStatementsFor(allWrites, now),
    plaintextStockItemEntries(allWrites),
  );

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
    warnings,
  });
};

/** Transition one or many stock allocations through `STOCK_ALLOCATION_MACHINE`
 *  atomically inside one write transaction. Validates all targets before
 *  writing any row. */
export const transitionStockAllocations = async (
  input: TransitionAllocationsInput,
): Promise<
  Result<TransitionAllocationsSuccess, TransitionAllocationsError>
> => {
  const result = await withTransaction((tx) =>
    transitionStockAllocationsOn(tx, input),
  );
  return result.ok ? result : errorResult({ code: result.error });
};
