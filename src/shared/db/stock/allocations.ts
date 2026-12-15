/** Reserve or check out the root item and its required kit in one transaction. */

import { logActivity } from "#db/activity-log.ts";
import { resultRows, type TxScope, withTransaction } from "#db/client.ts";
import { recordsOf } from "#db/record-table.ts";
import { equalIf, valued } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { sql } from "#db/sql.ts";
import { allKitLinksQuery } from "#db/stock/accessories.ts";
import {
  activeAllocationsForItemsOn,
  customerBookingFields,
  customerBookingRows,
  type LiveAllocationItem,
  readAllocationItemsOn,
  updateUnitStatusesBatchOn,
  writtenBatchOn,
} from "#db/stock/allocation-guards.ts";
import { firstRowOn, writtenRowOn } from "#db/stock/revision-writes.ts";
import { mapNotNullish, requiredMapValue } from "#fp";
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
import {
  KitQuantityOverflow,
  readKitQuantity,
} from "#shared/stock/kit-rollup.ts";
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
    readonly includeKit?: boolean | undefined;
  } & (
      | { readonly attendeeId: number; readonly idempotencyKey?: undefined }
      | {
          readonly attendeeId?: undefined;
          readonly idempotencyKey?: string | undefined;
        }
    );

type AllocateStockSuccess = {
  readonly accessoryAllocations: readonly StockAllocation[];
  readonly allocation: StockAllocation;
  readonly replayed: boolean;
};

export type AllocateStockError =
  | AllocationCheckFailure
  | { readonly code: "kit_quantity_overflow"; readonly itemId: number }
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

// API keys cannot contain a colon. The root id keeps separate hires of
// the same kit distinct even if the operator later changes its contents.
const allocationKeys = ({
  idempotencyKey: key,
  includeKit,
}: AllocateStockInput) => {
  if (key === undefined) return null;
  const kit = `kit:${key}`;
  return { both: [key, kit], root: includeKit ? kit : key };
};

const accessoryKey = (rootId: number, itemId: number | "*") =>
  `accessory:${rootId}:${itemId}`;

/** Return surviving live accessory allocation rows from a keyed kit creation. */
const replayAccessoriesOn = async (tx: TxScope, root: StockAllocation) => {
  const pattern = accessoryKey(root.id, "*");
  const rows = from(allocTable)
    .where({ listingAttendeeId: root.listingAttendeeId })
    .where((row) => valued<boolean>(sql`${row.idempotencyKey} GLOB ${pattern}`))
    .sortedBy("id")
    .everyColumn();
  return resultRows(await tx.execute(rows));
};

const checkIdempotentReplayOn = async (
  tx: TxScope,
  input: AllocateStockInput,
  keys: ReturnType<typeof allocationKeys>,
): Promise<Result<AllocateStockSuccess, AllocateStockError> | null> => {
  if (keys === null) return null;
  const prior = await firstRowOn(
    tx,
    from(allocTable).where({ idempotencyKey: keys.both }).everyColumn(),
  );
  if (prior === undefined) return null;
  if (
    prior.idempotencyKey !== keys.root ||
    !allocationReplayMatches(prior, input)
  ) {
    return errorResult({ code: "idempotency_conflict" });
  }
  return okResult({
    accessoryAllocations: input.includeKit
      ? await replayAccessoriesOn(tx, prior)
      : [],
    allocation: prior,
    replayed: true,
  });
};

const loadTargetBookingOn = async (tx: TxScope, input: AllocateStockInput) => {
  const booking = await firstRowOn(
    tx,
    customerBookingRows()
      .where({ id: input.listingAttendeeId })
      .where((line) => equalIf(line.attendeeId, input.attendeeId))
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

const allocationInsertStatement = (
  entry: PlannedAllocationItem,
  input: AllocateStockInput,
  now: string,
  idempotencyKey: string | null,
) =>
  allocRecords.insertStatement({
    created: now,
    idempotencyKey,
    initialStatus: input.status,
    listingAttendeeId: input.listingAttendeeId,
    quantity: entry.quantity,
    revision: 1,
    status: input.status,
    stockItemId: entry.itemId,
    updatedAt: now,
  });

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

const allocationPlanOn = async (tx: TxScope, input: AllocateStockInput) => {
  const kitLinks = input.includeKit
    ? resultRows(await tx.execute(allKitLinksQuery()))
    : [];
  return readKitQuantity(() =>
    planAllocationItems({
      includeKit: input.includeKit === true,
      kitLinks,
      quantity: input.quantity,
      rootItemId: input.stockItemId,
    }),
  );
};

export const allocateStockToBooking = (
  input: AllocateStockInput,
): Promise<Result<AllocateStockSuccess, AllocateStockError>> =>
  withTransaction(async (tx) => {
    const keys = allocationKeys(input);
    const replay = await checkIdempotentReplayOn(tx, input, keys);
    if (replay !== null) return replay;

    const bookingResult = await loadTargetBookingOn(tx, input);
    if (!bookingResult.ok) return bookingResult;
    const booking = bookingResult.value;

    const timezone = settingsRead.timezone;
    const targetWindow = bookingWindowOf(booking, timezone);
    const planned = await allocationPlanOn(tx, input);
    if (planned instanceof KitQuantityOverflow) {
      return errorResult({
        code: "kit_quantity_overflow",
        itemId: planned.itemId,
      });
    }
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
    const [root, ...accessories] = planned;
    const rootEntry = requireValue(root, "The allocation plan has no root");
    const savedRoot = await writtenRowOn(
      tx,
      await allocationInsertStatement(
        rootEntry,
        input,
        now,
        keys?.root ?? null,
      ),
      rootEntry.itemId,
    );
    const accessoryAllocations = await writtenBatchOn(
      tx,
      await Promise.all(
        accessories.map(async (entry) => ({
          id: entry.itemId,
          statement: await allocationInsertStatement(
            entry,
            input,
            now,
            keys === null ? null : accessoryKey(savedRoot.id, entry.itemId),
          ),
        })),
      ),
    );
    const unitUpdates = mapNotNullish((entry: PlannedAllocationItem) => {
      const item = requiredMapValue(itemsById, entry.itemId);
      const nextStatus = nextStatusAfterCreate(item, input.status);
      return nextStatus === null ? null : { item, nextStatus };
    })(planned);
    const { movements } = await updateUnitStatusesBatchOn(tx, unitUpdates, now);
    if (movements.length > 0) await tx.batch(movements);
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
