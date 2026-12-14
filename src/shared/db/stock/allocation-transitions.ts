/**
 * Authoritative transactional transition command for one or many stock
 * allocations (`check_out`, `return`, `mark_lost`, `cancel`).
 */

import { pick } from "@std/collections";
import { logActivity } from "#db/activity-log.ts";
import { type TxScope, withTransaction } from "#db/client.ts";
import { readBatchOn } from "#db/read.ts";
import { recordsOf } from "#db/record-table.ts";
import { among, equal } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  type ActiveAllocationWithWindow,
  type AllocationLiveState,
  activeAllocationsForItemsOn,
  type LiveAllocationItem,
  readAllocationItemsOn,
  syncUnitItemStatusOn,
} from "#db/stock/allocation-guards.ts";
import type { StockAllocation } from "#db/stock/allocations.ts";
import {
  sameRevisionAndStatus,
  writtenRowOn,
} from "#db/stock/revision-writes.ts";
import { byId, mapSequential, requiredMapValue, sumOf } from "#fp";
import { addDays } from "#shared/dates.ts";
import { nowIso } from "#shared/now.ts";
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
  STOCK_ALLOCATION_MACHINE,
  type StockAllocationEvent,
} from "#shared/stock/machines.ts";
import {
  STOCK_ALLOCATION_ACTIVITY_NAME,
  UNIT_TRACKING_MODE,
} from "#shared/stock/primitives.ts";
import {
  type DateString,
  parseDateStringOrThrow,
} from "#shared/validation/date-string.ts";

const allocTable = tables.stock_allocations;
const itemRecords = recordsOf(tables.stock_items);
const allocRecords = recordsOf(allocTable);

/** Scopes delivery-driver run-sheet transitions to their assigned agents and
 *  visible calendar date. */
export type DeliveryTransitionScope = {
  readonly allowedAgentIds: readonly number[];
  readonly date: DateString;
};

export type TransitionAllocationsInput = {
  readonly deliveryScope?: DeliveryTransitionScope | undefined;
  readonly event: StockAllocationEvent;
  readonly targets: readonly AllocationTransitionTarget[];
};

export type TransitionAllocationsSuccess = {
  readonly allocations: readonly StockAllocation[];
  readonly warnings: readonly StockAllocationWarning[];
};

export type TransitionAllocationsError = {
  readonly code: StockAllocationFailure;
};

const deliveryOwnsBookingOnDate = (
  line: {
    readonly endAgentId: number | null;
    readonly endAt: string | null;
    readonly startAgentId: number | null;
    readonly startAt: string | null;
  },
  scope: DeliveryTransitionScope,
): boolean => {
  const startMatches =
    line.startAgentId !== null &&
    scope.allowedAgentIds.includes(line.startAgentId) &&
    line.startAt !== null &&
    line.startAt.slice(0, 10) === scope.date;
  const endMatches =
    line.endAgentId !== null &&
    scope.allowedAgentIds.includes(line.endAgentId) &&
    line.endAt !== null &&
    addDays(
      parseDateStringOrThrow(line.endAt.slice(0, 10), "booking end date"),
      -1,
    ) === scope.date;
  return startMatches || endMatches;
};

const syncUnitAfterTransitionOn = async (
  tx: TxScope,
  item: LiveAllocationItem,
  event: StockAllocationEvent,
  remainingReserved: number,
): Promise<readonly StockAllocationWarning[]> => {
  if (event === "check_out" && item.status !== "checked_out") {
    await syncUnitItemStatusOn(tx, item, "checked_out");
    return [];
  }
  if (
    event === "cancel" &&
    remainingReserved === 0 &&
    item.status === "reserved"
  ) {
    await syncUnitItemStatusOn(tx, item, "available");
    return [];
  }
  if (event === "return" && item.status === "checked_out") {
    const afterCheckIn = await syncUnitItemStatusOn(tx, item, "available");
    if (remainingReserved > 0) {
      await syncUnitItemStatusOn(tx, afterCheckIn, "reserved");
    }
    return [];
  }
  if (event === "mark_lost" && item.status === "checked_out") {
    await syncUnitItemStatusOn(tx, item, "missing");
    return remainingReserved > 0
      ? [
          {
            affected_count: remainingReserved,
            kind: "unit_future_reservations",
            sku: item.sku,
          },
        ]
      : [];
  }
  return [];
};

type ItemSyncContext = {
  readonly item: LiveAllocationItem;
  readonly remainingActive: readonly ActiveAllocationWithWindow[];
  readonly totalQuantity: number;
};

const syncBulkLossAfterTransitionOn = async (
  tx: TxScope,
  ctx: ItemSyncContext,
): Promise<readonly StockAllocationWarning[]> => {
  const { item, remainingActive, totalQuantity } = ctx;
  const nextQuantity = Math.max(0, item.quantity - totalQuantity);
  await writtenRowOn(
    tx,
    await itemRecords.updateStatement(
      item.id,
      { quantity: nextQuantity, revision: item.revision + 1 },
      (live) => equal(live.revision, item.revision),
    ),
    item.id,
  );
  const peak = peakOverlappingQuantity(remainingActive, null).peak;
  return peak > nextQuantity
    ? [
        {
          affected_count: peak - nextQuantity,
          kind: "bulk_future_shortage",
          sku: item.sku,
        },
      ]
    : [];
};

const syncItemAfterTransitionOn = (
  tx: TxScope,
  event: StockAllocationEvent,
  ctx: ItemSyncContext,
): Promise<readonly StockAllocationWarning[]> => {
  if (ctx.item.trackingMode === UNIT_TRACKING_MODE) {
    const remainingReserved = ctx.remainingActive.filter(
      (row) => row.status === "reserved",
    ).length;
    return syncUnitAfterTransitionOn(tx, ctx.item, event, remainingReserved);
  }
  if (event !== "mark_lost") return Promise.resolve([]);
  return syncBulkLossAfterTransitionOn(tx, ctx);
};

type StoredTransitionTarget = {
  readonly attendeeId: number;
  readonly created: string;
  readonly endAgentId: number | null;
  readonly endAt: string | null;
  readonly id: number;
  readonly listingAttendeeId: number;
  readonly listingId: number;
  readonly quantity: number;
  readonly revision: number;
  readonly startAgentId: number | null;
  readonly startAt: string | null;
  readonly status: StockAllocation["status"];
  readonly stockItemId: number;
};

type ValidTransitionTarget = {
  readonly next: {
    readonly revision: number;
    readonly status: StockAllocation["status"];
  };
  readonly stored: StoredTransitionTarget;
};

const loadTransitionTargetsOn = async (
  tx: TxScope,
  targetIds: readonly number[],
): Promise<StoredTransitionTarget[]> => {
  const [rows] = await readBatchOn(tx, [
    from(allocTable, { listingAttendee: {} })
      .where((alloc) => among(alloc.id, targetIds))
      .select((alloc) => ({
        ...pick(alloc, [
          "created",
          "id",
          "listingAttendeeId",
          "quantity",
          "revision",
          "status",
          "stockItemId",
        ]),
        ...pick(alloc.listingAttendee, [
          "attendeeId",
          "endAgentId",
          "endAt",
          "listingId",
          "startAgentId",
          "startAt",
        ]),
      })),
  ]);
  return rows;
};

const planOneTarget = (
  target: AllocationTransitionTarget,
  storedById: ReadonlyMap<number, StoredTransitionTarget>,
  input: TransitionAllocationsInput,
): Result<ValidTransitionTarget, StockAllocationFailure> => {
  const stored = storedById.get(target.id);
  if (stored === undefined) return errorResult("notFound");
  if (
    input.deliveryScope !== undefined &&
    !deliveryOwnsBookingOnDate(stored, input.deliveryScope)
  ) {
    return errorResult("not_yours");
  }
  const plan = STOCK_ALLOCATION_MACHINE.plan(stored, {
    event: input.event,
    revision: target.revision,
  });
  return plan.ok ? okResult({ next: plan.value, stored }) : plan;
};

const groupQuantityOf = sumOf(
  (entry: ValidTransitionTarget) => entry.stored.quantity,
);

const checkOutRefusalOrNull = (
  targetsByItem: ReadonlyMap<number, readonly ValidTransitionTarget[]>,
  state: AllocationLiveState,
): StockAllocationFailure | null => {
  for (const [itemId, group] of targetsByItem.entries()) {
    const refusal = checkOutTransitionRefusal({
      allocationQuantity: groupQuantityOf(group),
      existingActive: requiredMapValue(state.activeByItem, itemId),
      item: requiredMapValue(state.itemsById, itemId),
    });
    if (refusal !== null) return refusal;
  }
  return null;
};

const hasDuplicateTargets = (
  targets: readonly AllocationTransitionTarget[],
): boolean => new Set(targets.map((target) => target.id)).size < targets.length;

/** Transition one or many stock allocations through `STOCK_ALLOCATION_MACHINE`
 *  atomically inside one write transaction. Validates all targets before
 *  writing any row. */
export const transitionStockAllocations = (
  input: TransitionAllocationsInput,
): Promise<Result<TransitionAllocationsSuccess, TransitionAllocationsError>> =>
  withTransaction(async (tx) => {
    if (hasDuplicateTargets(input.targets))
      return errorResult({ code: "stale" });
    const targetIds = input.targets.map((target) => target.id);
    const storedById = byId(await loadTransitionTargetsOn(tx, targetIds));
    const planned = input.targets.map((target) =>
      planOneTarget(target, storedById, input),
    );
    const firstFailure = planned.find((entry) => !entry.ok);
    if (firstFailure !== undefined && !firstFailure.ok) {
      return errorResult({ code: firstFailure.error });
    }
    const validTargets = planned.map((entry) => requireSuccess(entry));

    const itemIds = [...new Set(validTargets.map((t) => t.stored.stockItemId))];
    const itemsById = await readAllocationItemsOn(tx, itemIds);
    const activeByItem = await activeAllocationsForItemsOn(
      tx,
      itemIds,
      settingsRead.timezone,
    );
    const targetsByItem = Map.groupBy(
      validTargets,
      (target) => target.stored.stockItemId,
    );
    if (input.event === "check_out") {
      const refusal = checkOutRefusalOrNull(targetsByItem, {
        activeByItem,
        itemsById,
      });
      if (refusal !== null) return errorResult({ code: refusal });
    }

    const now = nowIso();
    const updatedAllocations = await mapSequential(
      async ({ next, stored }: ValidTransitionTarget) =>
        writtenRowOn(
          tx,
          await allocRecords.updateStatement(
            stored.id,
            { revision: next.revision, status: next.status, updatedAt: now },
            sameRevisionAndStatus(stored),
          ),
          stored.id,
        ),
    )(validTargets);

    const transitioningIds = new Set(targetIds);
    const warningGroups = await mapSequential(
      async ([itemId, group]: readonly [
        number,
        readonly ValidTransitionTarget[],
      ]) => {
        const item = requiredMapValue(itemsById, itemId);
        const existingActive = requiredMapValue(activeByItem, itemId);
        const remainingActive =
          input.event === "check_out"
            ? existingActive
            : existingActive.filter((row) => !transitioningIds.has(row.id));
        return syncItemAfterTransitionOn(tx, input.event, {
          item,
          remainingActive,
          totalQuantity: groupQuantityOf(group),
        });
      },
    )([...targetsByItem.entries()]);

    const firstTarget = validTargets[0];
    if (firstTarget !== undefined) {
      await logActivity(
        `${STOCK_ALLOCATION_ACTIVITY_NAME} ${input.event} (${updatedAllocations.length})`,
        firstTarget.stored.listingId,
        firstTarget.stored.attendeeId,
        tx,
      );
    }

    return okResult({
      allocations: updatedAllocations,
      warnings: warningGroups.flat(),
    });
  });
