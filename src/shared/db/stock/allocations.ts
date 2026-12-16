/** Reserve or check out the root item and its required kit in one transaction. */

import { logActivity } from "#db/activity-log.ts";
import { resultRows, type TxScope, withTransaction } from "#db/client.ts";
import { readBatchOn } from "#db/read.ts";
import { recordsOf } from "#db/record-table.ts";
import { equalIf, valued } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { sql } from "#db/sql.ts";
import { kitDescendantLinksQuery } from "#db/stock/accessories.ts";
import {
  customerBookingFields,
  customerBookingRows,
  type LiveAllocationItem,
  readAllocationLiveStateOn,
} from "#db/stock/allocation-guards.ts";
import {
  movementStatementsFor,
  plaintextStockItemEntries,
  unitStatusWrite,
  writtenBatchOn,
  writtenRowOn,
} from "#db/stock/tx-writes.ts";
import { mapNotNullish, requiredMapValue } from "#fp";
import { nowIso } from "#shared/now.ts";
import { firstOf } from "#shared/required-value.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import {
  type AllocateStockError,
  type AllocationCheckFailure,
  type AllocationCoreFields,
  allocationReplayMatches,
  type BookingWindow,
  bookingWindowOf,
  checkNewAllocationForItem,
  type PlannedAllocationItem,
  planAllocationItems,
  type StockAllocationBlocker,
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

type AllocateStockInput = AllocationCoreFields<AllocationCreateStatus> & {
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

const resolveIdempotentReplayOn = async (
  tx: TxScope,
  input: AllocateStockInput,
  keys: NonNullable<ReturnType<typeof allocationKeys>>,
  prior: StockAllocation,
): Promise<Result<AllocateStockSuccess, AllocateStockError>> => {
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

const targetBookingQuery = (input: AllocateStockInput) =>
  customerBookingRows()
    .where({ id: input.listingAttendeeId })
    .where((line) => equalIf(line.attendeeId, input.attendeeId))
    .select(customerBookingFields);

const accessoryBlocker = (
  item: LiveAllocationItem,
  requested: number,
  failure: AllocationCheckFailure,
): StockAllocationBlocker => ({
  ...("available" in failure ? { available: failure.available } : {}),
  ...("conflictDay" in failure ? { conflictDay: failure.conflictDay } : {}),
  itemId: item.id,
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
  const bounds =
    input.status === "reserved" && targetWindow !== null
      ? {
          maxEndExclusive: targetWindow.endDay,
          minStart: targetWindow.startDay,
        }
      : undefined;
  const { activeByItem, itemsById } = await readAllocationLiveStateOn(
    tx,
    itemIds,
    timezone,
    bounds,
  );
  const rootItem = itemsById.get(input.stockItemId);
  if (rootItem === undefined) return errorResult({ code: "item_missing" });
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

const insertPlannedAllocationsOn = async (
  tx: TxScope,
  planned: readonly PlannedAllocationItem[],
  input: AllocateStockInput,
  keys: ReturnType<typeof allocationKeys>,
  now: string,
): Promise<{
  readonly accessoryAllocations: readonly StockAllocation[];
  readonly savedRoot: StockAllocation;
}> => {
  const [rootEntry, ...accessories] = firstOf(
    planned,
    "The allocation plan has no root",
  );
  const insertEntriesOn = async (
    entries: readonly PlannedAllocationItem[],
    keyOf: (entry: PlannedAllocationItem, index: number) => string | null,
  ) =>
    writtenBatchOn(
      tx,
      await Promise.all(
        entries.map(async (entry, index) => ({
          id: entry.itemId,
          statement: await allocationInsertStatement(
            entry,
            input,
            now,
            keyOf(entry, index),
          ),
        })),
      ),
    );
  if (keys !== null && accessories.length > 0) {
    const savedRoot = await writtenRowOn(
      tx,
      await allocationInsertStatement(rootEntry, input, now, keys.root),
      rootEntry.itemId,
    );
    const accessoryAllocations = await insertEntriesOn(accessories, (entry) =>
      accessoryKey(savedRoot.id, entry.itemId),
    );
    return { accessoryAllocations, savedRoot };
  }
  const [savedRoot, ...accessoryAllocations] = firstOf(
    await insertEntriesOn(planned, (_entry, index) =>
      index === 0 ? (keys?.root ?? null) : null,
    ),
    "Stock allocation insert batch missing root",
  );
  return { accessoryAllocations, savedRoot };
};

const readInitialAllocationStateOn = async (
  tx: TxScope,
  input: AllocateStockInput,
  keys: ReturnType<typeof allocationKeys>,
) => {
  const priorQuery = from(allocTable)
    .where({ idempotencyKey: keys?.both ?? [] })
    .everyColumn();
  if (input.includeKit) {
    const [bookings, priors, kitLinks] = await readBatchOn(tx, [
      targetBookingQuery(input),
      priorQuery,
      kitDescendantLinksQuery(input.stockItemId),
    ]);
    return { bookings, kitLinks, priors };
  }
  const [bookings, priors] = await readBatchOn(tx, [
    targetBookingQuery(input),
    priorQuery,
  ]);
  return {
    bookings,
    kitLinks: [] as DecodedRowOf<"stock_item_accessories">[],
    priors,
  };
};

export const allocateStockToBooking = (
  input: AllocateStockInput,
): Promise<Result<AllocateStockSuccess, AllocateStockError>> =>
  withTransaction(async (tx) => {
    const keys = allocationKeys(input);
    const { bookings, kitLinks, priors } = await readInitialAllocationStateOn(
      tx,
      input,
      keys,
    );
    if (keys !== null && priors[0] !== undefined) {
      return resolveIdempotentReplayOn(tx, input, keys, priors[0]);
    }
    const booking = bookings[0];
    if (booking === undefined) {
      return errorResult({ code: "booking_missing" });
    }
    if (booking.quantity <= 0) {
      return errorResult({ code: "booking_no_quantity" });
    }

    const timezone = settingsRead.timezone;
    const targetWindow = bookingWindowOf(booking, timezone);
    const planned = readKitQuantity(() =>
      planAllocationItems({
        includeKit: input.includeKit === true,
        kitLinks,
        quantity: input.quantity,
        rootItemId: input.stockItemId,
      }),
    );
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
    const { accessoryAllocations, savedRoot } =
      await insertPlannedAllocationsOn(tx, planned, input, keys, now);
    const unitWrites = mapNotNullish((entry: PlannedAllocationItem) => {
      const item = requiredMapValue(itemsById, entry.itemId);
      const nextStatus = nextStatusAfterCreate(item, input.status);
      return nextStatus === null ? null : unitStatusWrite(item, nextStatus);
    })(planned);
    await writtenBatchOn(
      tx,
      plaintextStockItemEntries(unitWrites),
      movementStatementsFor(unitWrites, now),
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
