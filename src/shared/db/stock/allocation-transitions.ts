/**
 * Authoritative transactional transition command for one or many stock
 * allocations (`check_out`, `return`, `mark_lost`, `cancel`).
 */

import { pick } from "@std/collections/pick";
import { logActivities } from "#db/activity-log.ts";
import { resultRows, type TxScope, withTransaction } from "#db/client.ts";
import { recordsOf } from "#db/record-table.ts";
import { among, equal } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  type ActiveAllocationWithWindow,
  ALLOCATION_ROW_COLS,
  type AllocationLiveState,
  type LiveAllocationItem,
  readAllocationLiveStateOn,
} from "#db/stock/allocation-guards.ts";
import type { StockAllocation } from "#db/stock/allocations.ts";
import {
  type GuardedStockItemWrite,
  planStockItemMovementsBatchOn,
  sameRevisionAndStatus,
  unitStatusWrite,
  writtenBatchOn,
} from "#db/stock/tx-writes.ts";
import { userAgents } from "#db/user-agents.ts";
import { byId, mapNotNullish, requiredMapValue, sumByKey } from "#fp";
import { t } from "#i18n";
import { addDays } from "#shared/dates.ts";
import { nowIso } from "#shared/now.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";
import {
  errorResult,
  okResult,
  type Result,
  requireSuccess,
} from "#shared/result.ts";
import type {
  AllocationTransitionTarget,
  StockAllocationWarning,
} from "#shared/stock/allocation-wire.ts";
import {
  checkOutTransitionRefusal,
  peakOverlappingQuantity,
  type StockAllocationFailure,
} from "#shared/stock/allocations.ts";
import {
  type DeliveryAllocationEvent,
  STOCK_ALLOCATION_MACHINE,
  type StockAllocationEvent,
  type StockItemStatus,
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

type PlannedUnitSync = {
  readonly followUpStatus: StockItemStatus | null;
  readonly item: LiveAllocationItem;
  readonly kind: "unit";
  readonly nextStatus: StockItemStatus;
  readonly warning: StockAllocationWarning | null;
};

type PlannedBulkLossSync = {
  readonly item: LiveAllocationItem;
  readonly kind: "bulk_loss";
  readonly nextQuantity: number;
  readonly warning: StockAllocationWarning | null;
};

type PlannedItemSync = PlannedBulkLossSync | PlannedUnitSync;

const unitSync = (
  item: LiveAllocationItem,
  nextStatus: StockItemStatus,
  followUpStatus: StockItemStatus | null = null,
  warning: StockAllocationWarning | null = null,
): PlannedUnitSync => ({
  followUpStatus,
  item,
  kind: "unit",
  nextStatus,
  warning,
});

const planUnitSync = (
  item: LiveAllocationItem,
  event: StockAllocationEvent,
  remainingReserved: number,
): PlannedUnitSync | null => {
  if (event === "check_out" && item.status !== "checked_out") {
    return unitSync(item, "checked_out");
  }
  if (
    event === "cancel" &&
    remainingReserved === 0 &&
    item.status === "reserved"
  ) {
    return unitSync(item, "available");
  }
  if (event === "return" && item.status === "checked_out") {
    return unitSync(
      item,
      "available",
      remainingReserved > 0 ? "reserved" : null,
    );
  }
  if (event === "mark_lost" && item.status === "checked_out") {
    return unitSync(
      item,
      "missing",
      null,
      remainingReserved > 0
        ? {
            affectedCount: remainingReserved,
            kind: "unit_future_reservations",
            sku: item.sku,
          }
        : null,
    );
  }
  return null;
};

type ItemSyncContext = {
  readonly item: LiveAllocationItem;
  readonly remainingActive: readonly ActiveAllocationWithWindow[];
  readonly totalQuantity: number;
};

const planBulkLossSync = (ctx: ItemSyncContext): PlannedBulkLossSync => {
  const { item, remainingActive, totalQuantity } = ctx;
  const nextQuantity = Math.max(0, item.quantity - totalQuantity);
  const peak = peakOverlappingQuantity(remainingActive, null).peak;
  return {
    item,
    kind: "bulk_loss",
    nextQuantity,
    warning:
      peak > nextQuantity
        ? {
            affectedCount: peak - nextQuantity,
            kind: "bulk_future_shortage",
            sku: item.sku,
          }
        : null,
  };
};

const planItemSync = (
  event: StockAllocationEvent,
  ctx: ItemSyncContext,
): PlannedItemSync | null => {
  if (ctx.item.trackingMode === UNIT_TRACKING_MODE) {
    const remainingReserved =
      event === "check_out"
        ? 0
        : ctx.remainingActive.filter((row) => row.status === "reserved").length;
    return planUnitSync(ctx.item, event, remainingReserved);
  }
  return event === "mark_lost" ? planBulkLossSync(ctx) : null;
};

const applyItemSyncsBatchOn = async (
  tx: TxScope,
  syncs: readonly PlannedItemSync[],
  now: string,
): Promise<readonly StockAllocationWarning[]> => {
  const unitSyncs = syncs.filter(
    (sync): sync is PlannedUnitSync => sync.kind === "unit",
  );
  const bulkSyncs = syncs.filter(
    (sync): sync is PlannedBulkLossSync => sync.kind === "bulk_loss",
  );
  const pass1Writes: readonly GuardedStockItemWrite[] = [
    ...unitSyncs.map(({ item, nextStatus }) =>
      unitStatusWrite(item, nextStatus),
    ),
    ...bulkSyncs.map(({ item, nextQuantity }) => ({
      changes: { quantity: nextQuantity, revision: item.revision + 1 },
      guard: (live: Node<"stock_items">) => equal(live.revision, item.revision),
      id: item.id,
    })),
  ];
  const pass1 = await planStockItemMovementsBatchOn(tx, pass1Writes, now);
  const pass2Writes = unitSyncs.flatMap((sync, index) =>
    sync.followUpStatus === null
      ? []
      : [
          unitStatusWrite(
            requireValue(
              pass1.rows[index],
              `Missing pass-1 unit row ${sync.item.id}`,
            ),
            sync.followUpStatus,
          ),
        ],
  );
  const pass2 = await planStockItemMovementsBatchOn(tx, pass2Writes, now);
  const movements = [...pass1.movements, ...pass2.movements];
  if (movements.length > 0) await tx.batch(movements);
  return mapNotNullish((sync: PlannedItemSync) => sync.warning)(syncs);
};

type StoredTransitionTarget = Awaited<
  ReturnType<typeof loadTransitionTargetsOn>
>[number];

type ValidTransitionTarget = {
  readonly next: StoredStatus<StockAllocation["status"]>;
  readonly stored: StoredTransitionTarget;
};

const loadTransitionTargetsOn = async (
  tx: TxScope,
  targetIds: readonly number[],
) => {
  const query = from(allocTable, { listingAttendee: {} })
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
  return resultRows(await tx.execute(query));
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
  state: AllocationLiveState,
): StockAllocationFailure | null => {
  for (const [itemId, allocationQuantity] of quantitiesByItem) {
    const refusal = checkOutTransitionRefusal({
      allocationQuantity,
      existingActive: requiredMapValue(state.activeByItem, itemId),
      item: requiredMapValue(state.itemsById, itemId),
    });
    if (refusal !== null) return refusal;
  }
  return null;
};

/** Transition one or many stock allocations through `STOCK_ALLOCATION_MACHINE`
 *  atomically inside one write transaction. Validates all targets before
 *  writing any row. */
export const transitionStockAllocations = (
  input: TransitionAllocationsInput,
): Promise<Result<TransitionAllocationsSuccess, TransitionAllocationsError>> =>
  withTransaction(async (tx) => {
    const targetIds = input.targets.map((target) => target.id);
    const transitioningIds = new Set(targetIds);
    if (transitioningIds.size < targetIds.length)
      return errorResult({ code: "stale" });
    const storedById = byId(await loadTransitionTargetsOn(tx, targetIds));
    const agentIds = input.deliveryScope
      ? await userAgents.getIds(input.deliveryScope.userId, tx)
      : [];
    const planned = input.targets.map((target) =>
      planOneTarget(target, storedById, input, agentIds),
    );
    const firstFailure = planned.find((entry) => !entry.ok);
    if (firstFailure !== undefined && !firstFailure.ok) {
      return errorResult({ code: firstFailure.error });
    }
    const validTargets = planned.map((entry) => requireSuccess(entry));

    const quantitiesByItem = transitionQuantitiesByItem(validTargets);
    const itemIds = [...quantitiesByItem.keys()];
    const liveState = await readAllocationLiveStateOn(
      tx,
      itemIds,
      settingsRead.timezone,
    );
    const { activeByItem, itemsById } = liveState;
    if (input.event === "check_out") {
      const refusal = checkOutRefusalOrNull(quantitiesByItem, liveState);
      if (refusal !== null) return errorResult({ code: refusal });
    }

    const now = nowIso();
    const updatedAllocations = await writtenBatchOn(
      tx,
      await Promise.all(
        validTargets.map(async ({ next, stored }) => ({
          id: stored.id,
          statement: await allocRecords.updateStatement(
            stored.id,
            { revision: next.revision, status: next.status, updatedAt: now },
            sameRevisionAndStatus(stored),
          ),
        })),
      ),
    );

    const itemSyncs = mapNotNullish((itemId: number) => {
      const item = requiredMapValue(itemsById, itemId);
      const existingActive = requiredMapValue(activeByItem, itemId);
      const remainingActive =
        input.event === "check_out"
          ? existingActive
          : existingActive.filter((row) => !transitioningIds.has(row.id));
      return planItemSync(input.event, {
        item,
        remainingActive,
        totalQuantity: requiredMapValue(quantitiesByItem, itemId),
      });
    })(itemIds);
    const warnings = await applyItemSyncsBatchOn(tx, itemSyncs, now);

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
  });
