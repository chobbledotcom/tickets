/**
 * Authoritative transactional write command for creating date-aware booking
 * stock allocations (`stock_allocations`).
 */

import { logActivity } from "#db/activity-log.ts";
import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { resultRows, type TxScope, withTransaction } from "#db/client.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { allKitLinksQuery } from "#db/stock/accessories.ts";
import {
  type AllocationLiveState,
  activeAllocationsForItemsOn,
  bookingLineBaseSelect,
  type LiveAllocationItem,
  readAllocationItemsOn,
  syncUnitItemStatusOn,
} from "#db/stock/allocation-guards.ts";
import { firstRowOn, writtenRowOn } from "#db/stock/revision-writes.ts";
import { insertInto } from "#db/write.ts";
import { mapSequential, requiredMapValue } from "#fp";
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
  type StockAllocationFailure,
} from "#shared/stock/allocations.ts";
import type { AllocationCreateStatus } from "#shared/stock/machines.ts";
import {
  STOCK_ALLOCATION_ACTIVITY_NAME,
  UNIT_TRACKING_MODE,
} from "#shared/stock/primitives.ts";

const allocTable = tables.stock_allocations;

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

export type AllocateStockError = Omit<AllocationCheckFailure, "code"> & {
  readonly blockers?: readonly StockAllocationBlocker[] | undefined;
  readonly code: StockAllocationFailure;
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
    from(tables.listing_attendees, { attendee: {}, listing: {} })
      .where({ id: listingAttendeeId })
      .select((line) => ({
        ...bookingLineBaseSelect(line),
        attendeeId: line.attendeeId,
        attendeeKind: line.attendee.kind,
      })),
  );
  if (booking === undefined || booking.attendeeKind !== ATTENDEE_KIND) {
    return errorResult<AllocateStockError>({ code: "booking_missing" });
  }
  if (booking.quantity <= 0) {
    return errorResult<AllocateStockError>({ code: "booking_no_quantity" });
  }
  return okResult(booking);
};

const accessoryBlockerOrNull = (
  entry: PlannedAllocationItem,
  state: AllocationLiveState,
  targetStatus: AllocationCreateStatus,
  targetWindow: BookingWindow,
): StockAllocationBlocker | null => {
  const item = requiredMapValue(state.itemsById, entry.itemId);
  const check = checkNewAllocationForItem({
    existingActive: state.activeByItem.get(item.id) ?? [],
    item,
    requestedQuantity: entry.quantity,
    targetStatus,
    targetWindow,
  });
  if (check.ok) return null;
  return {
    ...(check.error.available === undefined
      ? {}
      : { available: check.error.available }),
    ...(check.error.conflictDay === undefined
      ? {}
      : { conflict_day: check.error.conflictDay }),
    item_id: item.id,
    name: item.name,
    reason: check.error.code,
    requested: entry.quantity,
    sku: item.sku,
  };
};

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
  bookingId: number,
  input: AllocateStockInput,
  now: string,
): Promise<StockAllocation> => {
  const item = requiredMapValue(itemsById, entry.itemId);
  const allocation = await writtenRowOn(
    tx,
    insertInto(allocTable, {
      created: now,
      idempotencyKey: entry.isAccessory ? null : (input.idempotencyKey ?? null),
      listingAttendeeId: bookingId,
      quantity: entry.quantity,
      revision: 1,
      status: input.status,
      stockItemId: item.id,
      updatedAt: now,
    }).returning(
      "created",
      "id",
      "idempotencyKey",
      "listingAttendeeId",
      "quantity",
      "revision",
      "status",
      "stockItemId",
      "updatedAt",
    ),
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
  const rootCheck = checkNewAllocationForItem({
    existingActive: activeByItem.get(rootItem.id) ?? [],
    item: rootItem,
    requestedQuantity: input.quantity,
    targetStatus: input.status,
    targetWindow,
  });
  if (!rootCheck.ok) return errorResult(rootCheck.error);

  const blockers = planned
    .filter((entry) => entry.isAccessory)
    .flatMap((entry) => {
      const blocker = accessoryBlockerOrNull(
        entry,
        { activeByItem, itemsById },
        input.status,
        targetWindow,
      );
      return blocker === null ? [] : [blocker];
    });
  if (blockers.length > 0) {
    return errorResult({ blockers, code: "kit_blocked" });
  }
  return okResult({ itemsById, rootItem });
};

/** Allocate one stock item (plus optional required kit DAG accessories) to a
 *  customer booking line inside a single write transaction. */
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
    const targetWindow = bookingWindowOf({
      endAt: booking.endAt,
      listingDate: booking.listingDate,
      startAt: booking.startAt,
      timezone,
    });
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
      insertPlannedRowOn(tx, entry, itemsById, booking.id, input, now),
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
