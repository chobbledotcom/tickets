/** Reserve or check out the root item and its required kit in one transaction. */

import { logActivity } from "#db/activity-log.ts";
import { resultRows, type TxScope, withTransaction } from "#db/client.ts";
import { recordsOf } from "#db/record-table.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { allKitLinksQuery } from "#db/stock/accessories.ts";
import {
  activeAllocationsForItemsOn,
  customerBookingFields,
  customerBookingRows,
  type LiveAllocationItem,
  readAllocationItemsOn,
  syncUnitItemStatusOn,
} from "#db/stock/allocation-guards.ts";
import { firstRowOn, writtenRowOn } from "#db/stock/revision-writes.ts";
import { mapNotNullish, mapSequential, requiredMapValue } from "#fp";
import { nowIso } from "#shared/now.ts";
import { requireValue } from "#shared/required-value.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { StockAllocationBlocker } from "#shared/stock/allocation-wire.ts";
import {
  type AllocationCheckFailure,
  type AllocationCoreFields,
  allocationReplayMatches,
  type BookingWindow,
  bookingWindowOf,
  checkNewAllocationForItem,
  type PlannedAllocationItem,
  planAllocationItems,
} from "#shared/stock/allocations.ts";
import type { AllocationCreateStatus } from "#shared/stock/machines.ts";
import {
  STOCK_ALLOCATION_ACTIVITY_NAME,
  UNIT_TRACKING_MODE,
} from "#shared/stock/primitives.ts";

const allocTable = tables.stock_allocations;
const allocRecords = recordsOf(allocTable);

export type StockAllocation = DecodedRowOf<"stock_allocations">;

export type AllocateStockInput =
  AllocationCoreFields<AllocationCreateStatus> & {
    readonly idempotencyKey?: string | undefined;
    readonly includeKit?: boolean | undefined;
  };

export type AllocateStockSuccess = {
  readonly accessoryAllocations: readonly StockAllocation[];
  readonly allocation: StockAllocation;
  readonly replayed: boolean;
};

export type AllocateStockError =
  | AllocationCheckFailure
  | {
      readonly blockers: readonly StockAllocationBlocker[];
      readonly code: "kit_blocked";
    }
  | {
      readonly code:
        | "booking_missing"
        | "booking_no_quantity"
        | "idempotency_conflict"
        | "item_missing";
    };

const checkIdempotentReplayOn = async (
  tx: TxScope,
  input: AllocateStockInput,
): Promise<Result<AllocateStockSuccess, AllocateStockError> | null> => {
  if (input.idempotencyKey === undefined) return null;
  const prior = await firstRowOn(
    tx,
    from(allocTable)
      .where({ idempotencyKey: input.idempotencyKey })
      .everyColumn(),
  );
  if (prior === undefined) return null;
  return allocationReplayMatches(prior, input)
    ? okResult({
        accessoryAllocations: [],
        allocation: prior,
        replayed: true,
      })
    : errorResult({ code: "idempotency_conflict" });
};

const loadTargetBookingOn = async (tx: TxScope, listingAttendeeId: number) => {
  const booking = await firstRowOn(
    tx,
    customerBookingRows()
      .where({ id: listingAttendeeId })
      .select(customerBookingFields),
  );
  if (booking === undefined) {
    return errorResult<AllocateStockError>({ code: "booking_missing" });
  }
  if (booking.quantity <= 0) {
    return errorResult<AllocateStockError>({ code: "booking_no_quantity" });
  }
  return okResult(booking);
};

const accessoryBlocker = (
  item: LiveAllocationItem,
  requested: number,
  failure: AllocationCheckFailure,
): StockAllocationBlocker => ({
  ...("available" in failure ? { available: failure.available } : {}),
  ...("conflictDay" in failure ? { conflict_day: failure.conflictDay } : {}),
  item_id: item.id,
  name: item.name,
  reason: failure.code,
  requested,
  sku: item.sku,
});

const nextStatusAfterCreate = (
  item: LiveAllocationItem,
  status: AllocationCreateStatus,
): "checked_out" | "reserved" | null => {
  if (item.trackingMode !== UNIT_TRACKING_MODE) return null;
  if (status === "checked_out" && item.status !== "checked_out") {
    return "checked_out";
  }
  return status === "reserved" && item.status === "available"
    ? "reserved"
    : null;
};

const insertPlannedRowOn = async (
  tx: TxScope,
  entry: PlannedAllocationItem,
  itemsById: ReadonlyMap<number, LiveAllocationItem>,
  input: AllocateStockInput,
  now: string,
): Promise<StockAllocation> => {
  const item = requiredMapValue(itemsById, entry.itemId);
  const allocation = await writtenRowOn(
    tx,
    await allocRecords.insertStatement({
      created: now,
      idempotencyKey: entry.isAccessory ? null : (input.idempotencyKey ?? null),
      listingAttendeeId: input.listingAttendeeId,
      quantity: entry.quantity,
      revision: 1,
      status: input.status,
      stockItemId: item.id,
      updatedAt: now,
    }),
    item.id,
  );
  const nextStatus = nextStatusAfterCreate(item, input.status);
  if (nextStatus !== null) {
    await syncUnitItemStatusOn(tx, item, nextStatus);
  }
  return allocation;
};

const validatePlannedAllocationsOn = async (
  tx: TxScope,
  planned: readonly PlannedAllocationItem[],
  input: AllocateStockInput,
  targetWindow: BookingWindow,
  timezone: string,
): Promise<
  Result<
    {
      readonly itemsById: ReadonlyMap<number, LiveAllocationItem>;
      readonly rootItem: LiveAllocationItem;
    },
    AllocateStockError
  >
> => {
  const itemIds = planned.map((entry) => entry.itemId);
  const itemsById = await readAllocationItemsOn(tx, itemIds);
  const rootItem = itemsById.get(input.stockItemId);
  if (rootItem === undefined) return errorResult({ code: "item_missing" });
  const activeByItem = await activeAllocationsForItemsOn(tx, itemIds, timezone);
  const check = (item: LiveAllocationItem, requestedQuantity: number) =>
    checkNewAllocationForItem({
      existingActive: activeByItem.get(item.id) ?? [],
      item,
      requestedQuantity,
      targetStatus: input.status,
      targetWindow,
    });
  const rootCheck = check(rootItem, input.quantity);
  if (!rootCheck.ok) return rootCheck;

  const blockers = mapNotNullish((entry: PlannedAllocationItem) => {
    if (!entry.isAccessory) return null;
    const item = requiredMapValue(itemsById, entry.itemId);
    const result = check(item, entry.quantity);
    return result.ok
      ? null
      : accessoryBlocker(item, entry.quantity, result.error);
  })(planned);
  if (blockers.length > 0) {
    return errorResult({ blockers, code: "kit_blocked" });
  }
  return okResult({ itemsById, rootItem });
};

export const allocateStockToBooking = (
  input: AllocateStockInput,
): Promise<Result<AllocateStockSuccess, AllocateStockError>> =>
  withTransaction(async (tx) => {
    const replay = await checkIdempotentReplayOn(tx, input);
    if (replay !== null) return replay;

    const bookingResult = await loadTargetBookingOn(
      tx,
      input.listingAttendeeId,
    );
    if (!bookingResult.ok) return bookingResult;
    const booking = bookingResult.value;

    const timezone = settingsRead.timezone;
    const targetWindow = bookingWindowOf(booking, timezone);
    const kitLinks = input.includeKit
      ? resultRows(await tx.execute(allKitLinksQuery()))
      : [];
    const planned = planAllocationItems({
      includeKit: input.includeKit === true,
      kitLinks,
      quantity: input.quantity,
      rootItemId: input.stockItemId,
    });
    const validated = await validatePlannedAllocationsOn(
      tx,
      planned,
      input,
      targetWindow,
      timezone,
    );
    if (!validated.ok) return validated;
    const { itemsById, rootItem } = validated.value;

    const now = nowIso();
    const inserted = await mapSequential((entry: PlannedAllocationItem) =>
      insertPlannedRowOn(tx, entry, itemsById, input, now),
    )(planned);
    const [rootAllocation, ...accessoryAllocations] = inserted;
    const savedRoot = requireValue(
      rootAllocation,
      "Root allocation missing after insert",
    );
    await logActivity(
      `${STOCK_ALLOCATION_ACTIVITY_NAME} '${rootItem.sku}' (${input.status}, qty ${input.quantity}) on '${booking.listingName}'`,
      booking.listingId,
      booking.attendeeId,
      tx,
    );
    return okResult({
      accessoryAllocations,
      allocation: savedRoot,
      replayed: false,
    });
  });
