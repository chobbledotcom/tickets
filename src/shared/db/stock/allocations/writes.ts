/** Reserve or check out the root item and its required kit in one transaction. */

import { logActivity } from "#db/activity-log.ts";
import {
  enabledFeaturesSettingQuery,
  isWarehouseEnabledFromRows,
} from "#db/admin-features.ts";
import { type TxScope, withTransaction } from "#db/client.ts";
import { readBatchOn } from "#db/read.ts";
import { recordsOf } from "#db/record-table.ts";
import { equalIf } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { kitDescendantLinksQuery } from "#db/stock/accessories.ts";
import {
  allocationsByKeyGlobOn,
  customerBookingFields,
  customerBookingRows,
  type LiveAllocationItem,
  readAllocationLiveStateOn,
} from "#db/stock/allocations/guards.ts";
import {
  movementStatementsFor,
  type PlaintextStockItemWrite,
  plaintextStockItemEntries,
  sameRevisionAndStatus,
  unitStatusWrite,
  writtenBatchOn,
  writtenRowOn,
} from "#db/stock/tx-writes.ts";
import { mapNotNullish, requiredMapValue } from "#fp";
import { nowIso } from "#shared/now.ts";
import { firstOf } from "#shared/required-value.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import {
  accessoryBlocker,
  checkNewAllocationForItem,
  checkTransferHoldForItem,
  orderChangeConflictOrNull,
  type PlannedAllocationItem,
  planAllocationItems,
} from "#shared/stock/allocations/checks.ts";
import {
  type AllocateStockError,
  type AllocationCoreFields,
  allocationReplayMatches,
  type BookingWindow,
  bookingWindowOf,
  hasManualHold,
} from "#shared/stock/allocations/rules.ts";
import type {
  ReviewedAssignCommand,
  ReviewedBookingFacts,
  TransferHoldCommand,
} from "#shared/stock/allocations/wire.ts";
import {
  KitQuantityOverflow,
  readKitQuantity,
} from "#shared/stock/kit-rollup.ts";
import type { AllocationCreateStatus } from "#shared/stock/machines.ts";
import {
  STOCK_ALLOCATION_ACTIVITY_NAME,
  UNIT_TRACKING_MODE,
} from "#shared/stock/primitives.ts";
import { todayDateInTz } from "#shared/timezone.ts";

const allocTable = tables.stock_allocations;
const allocRecords = recordsOf(allocTable);

export type StockAllocation = DecodedRowOf<"stock_allocations">;

type AllocateStockInput = AllocationCoreFields<AllocationCreateStatus> & {
  readonly includeKit?: boolean | undefined;
  readonly idempotencyKey?: string | undefined;
};

type CommitAllocationInput = AllocationCoreFields<AllocationCreateStatus> & {
  readonly attendeeId?: number | undefined;
  readonly idempotencyKey?: string | undefined;
  readonly includeKit?: boolean | undefined;
  readonly review?: ReviewedBookingFacts | undefined;
  readonly transferRevision?: number | undefined;
};

type AllocateStockSuccess = {
  readonly accessoryAllocations: readonly StockAllocation[];
  readonly allocation: StockAllocation;
  readonly replayed: boolean;
};

// API keys cannot contain a colon. Namespace transfer vs assign and kit vs
// plain so reusing one key across different modes is always a conflict.
const allocationKeys = ({
  idempotencyKey: key,
  includeKit,
  transferRevision,
}: CommitAllocationInput) => {
  if (key === undefined) return null;
  const plain = key;
  const kit = `kit:${key}`;
  const transferPlain = `transfer:${key}`;
  const transferKit = `transfer:kit:${key}`;
  const root =
    transferRevision !== undefined
      ? includeKit
        ? transferKit
        : transferPlain
      : includeKit
        ? kit
        : plain;
  return { both: [plain, kit, transferPlain, transferKit], root };
};

const accessoryKey = (rootId: number, itemId: number | "*") =>
  `accessory:${rootId}:${itemId}`;

/** Return surviving live accessory allocation rows from a keyed kit creation. */
const replayAccessoriesOn = (tx: TxScope, root: StockAllocation) =>
  allocationsByKeyGlobOn(
    tx,
    accessoryKey(root.id, "*"),
    root.listingAttendeeId,
  );

const resolveIdempotentReplayOn = async (
  tx: TxScope,
  input: CommitAllocationInput,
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

const targetBookingQuery = (input: CommitAllocationInput) =>
  customerBookingRows()
    .where({ id: input.listingAttendeeId })
    .where((line) => equalIf(line.attendeeId, input.attendeeId))
    .select(customerBookingFields);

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
  input: CommitAllocationInput,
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
  input: CommitAllocationInput,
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
  const { activeByItem, activeItemIds, itemsById } =
    await readAllocationLiveStateOn(tx, itemIds, timezone, bounds);
  const rootItem = itemsById.get(input.stockItemId);
  if (rootItem === undefined) return errorResult({ code: "item_missing" });
  const today = todayDateInTz(timezone);
  const check = (item: LiveAllocationItem, requestedQuantity: number) =>
    checkNewAllocationForItem({
      existingActive: activeByItem.get(item.id) ?? [],
      item,
      manualHold: hasManualHold(item, activeItemIds.has(item.id)),
      requestedQuantity,
      targetStatus: input.status,
      targetWindow,
      today,
    });
  const rootCheck =
    input.transferRevision !== undefined
      ? checkTransferHoldForItem({
          expectedRevision: input.transferRevision,
          item: rootItem,
          manualHold: hasManualHold(rootItem, activeItemIds.has(rootItem.id)),
          requestedQuantity: input.quantity,
          targetWindow,
        })
      : check(rootItem, input.quantity);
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
  input: CommitAllocationInput,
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
  input: CommitAllocationInput,
  keys: ReturnType<typeof allocationKeys>,
) => {
  const priorQuery = from(allocTable)
    .where({ idempotencyKey: keys?.both ?? [] })
    .everyColumn();
  if (input.includeKit) {
    const [featureRows, bookings, priors, kitLinks] = await readBatchOn(tx, [
      enabledFeaturesSettingQuery(),
      targetBookingQuery(input),
      priorQuery,
      kitDescendantLinksQuery(input.stockItemId),
    ]);
    return {
      bookings,
      kitLinks,
      priors,
      warehouseEnabled: isWarehouseEnabledFromRows(featureRows),
    };
  }
  const [featureRows, bookings, priors] = await readBatchOn(tx, [
    enabledFeaturesSettingQuery(),
    targetBookingQuery(input),
    priorQuery,
  ]);
  return {
    bookings,
    kitLinks: [] as DecodedRowOf<"stock_item_accessories">[],
    priors,
    warehouseEnabled: isWarehouseEnabledFromRows(featureRows),
  };
};

const transferRootWrite = (
  item: LiveAllocationItem,
): PlaintextStockItemWrite =>
  item.trackingMode === UNIT_TRACKING_MODE
    ? {
        changes: { revision: item.revision + 1 },
        guard: sameRevisionAndStatus(item),
        id: item.id,
      }
    : unitStatusWrite(item, "available");

const itemWritesForCommit = (
  planned: readonly PlannedAllocationItem[],
  itemsById: ReadonlyMap<number, LiveAllocationItem>,
  input: CommitAllocationInput,
): PlaintextStockItemWrite[] =>
  mapNotNullish(
    (entry: PlannedAllocationItem): PlaintextStockItemWrite | null => {
      const item = requiredMapValue(itemsById, entry.itemId);
      if (!entry.isAccessory && input.transferRevision !== undefined) {
        return transferRootWrite(item);
      }
      const nextStatus = nextStatusAfterCreate(item, input.status);
      return nextStatus === null ? null : unitStatusWrite(item, nextStatus);
    },
  )(planned);

const commitActivityMessage = (
  input: CommitAllocationInput,
  sku: string,
  listingName: string,
): string =>
  input.transferRevision !== undefined
    ? `Transferred manual hold on '${sku}' (qty ${input.quantity}) to '${listingName}'`
    : `${STOCK_ALLOCATION_ACTIVITY_NAME} '${sku}' (${input.status}, qty ${input.quantity}) on '${listingName}'`;

const validateBookingTarget = (
  booking: {
    readonly endAt: string | null;
    readonly listingDate: string | null;
    readonly quantity: number;
    readonly startAt: string | null;
  },
  review: ReviewedBookingFacts | undefined,
  timezone: string,
): Result<BookingWindow, AllocateStockError> => {
  if (booking.quantity <= 0) {
    return errorResult({ code: "booking_no_quantity" });
  }
  const targetWindow = bookingWindowOf(booking, timezone);
  const drift =
    review !== undefined
      ? orderChangeConflictOrNull(review, targetWindow, booking.quantity)
      : null;
  return drift !== null ? errorResult(drift) : okResult(targetWindow);
};

const commitStockAllocationOn = async (
  tx: TxScope,
  input: CommitAllocationInput,
): Promise<Result<AllocateStockSuccess, AllocateStockError>> => {
  const keys = allocationKeys(input);
  const { bookings, kitLinks, priors, warehouseEnabled } =
    await readInitialAllocationStateOn(tx, input, keys);
  if (!warehouseEnabled) return errorResult({ code: "warehouse_disabled" });
  const [booking] = bookings;
  if (booking === undefined) return errorResult({ code: "booking_missing" });
  if (keys !== null && priors[0] !== undefined) {
    return resolveIdempotentReplayOn(tx, input, keys, priors[0]);
  }
  const timezone = settingsRead.timezone;
  const bookingCheck = validateBookingTarget(booking, input.review, timezone);
  if (!bookingCheck.ok) return bookingCheck;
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
    bookingCheck.value,
    timezone,
  );
  if (!validated.ok) return validated;
  const { itemsById, rootItem } = validated.value;

  const now = nowIso();
  const { accessoryAllocations, savedRoot } = await insertPlannedAllocationsOn(
    tx,
    planned,
    input,
    keys,
    now,
  );
  const itemWrites = itemWritesForCommit(planned, itemsById, input);
  await writtenBatchOn(
    tx,
    plaintextStockItemEntries(itemWrites),
    movementStatementsFor(itemWrites, now),
  );
  await logActivity(
    commitActivityMessage(input, rootItem.sku, booking.listingName),
    booking.listingId,
    booking.attendeeId,
    tx,
  );
  return okResult({
    accessoryAllocations,
    allocation: savedRoot,
    replayed: false,
  });
};

const commitStockAllocation = (
  input: CommitAllocationInput,
): Promise<Result<AllocateStockSuccess, AllocateStockError>> =>
  withTransaction((tx) => commitStockAllocationOn(tx, input));

const reviewedCommitBase = (
  input: ReviewedAssignCommand | TransferHoldCommand,
) => ({
  attendeeId: input.attendeeId,
  idempotencyKey: input.idempotencyKey,
  includeKit: input.includeKit,
  listingAttendeeId: input.listingAttendeeId,
  quantity: input.quantity,
  review: {
    expectedDates: input.expectedDates,
    expectedOrderQuantity: input.expectedOrderQuantity,
  },
  stockItemId: input.stockItemId,
});

export const allocateStockToBooking = (
  input: AllocateStockInput,
): Promise<Result<AllocateStockSuccess, AllocateStockError>> =>
  commitStockAllocation(input);

/** Reserve, check out, or transfer a manual hold after verifying reviewed order facts. */
export const commitReviewedStockAssignment = (
  input: ReviewedAssignCommand | TransferHoldCommand,
): Promise<Result<AllocateStockSuccess, AllocateStockError>> =>
  commitStockAllocation({
    ...reviewedCommitBase(input),
    ...(input.kind === "transfer_hold"
      ? { status: "reserved" as const, transferRevision: input.revision }
      : { status: input.status }),
  });
