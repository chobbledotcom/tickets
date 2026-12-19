/** Reserve or check out the root item and its required kit in one transaction. */

import { logActivity } from "#db/activity-log.ts";
import { customerBookingRows } from "#db/attendees/booking-lines.ts";
import { type TxScope, withTransaction } from "#db/client.ts";
import { equalIf } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { kitDescendantLinksQuery } from "#db/stock/accessories.ts";
import { createAllocationsOn } from "#db/stock/allocations/create.ts";
import {
  allocationsByKeyGlobOn,
  customerBookingFields,
  type LiveAllocationItem,
  readAllocationLiveStateOn,
} from "#db/stock/allocations/guards.ts";
import { transferHoldStatement } from "#db/stock/holds.ts";
import { firstRowOn, writtenRowOn } from "#db/stock/tx-writes.ts";
import { readWarehouseBatchOn } from "#db/stock/warehouse.ts";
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
  windowsOverlap,
} from "#shared/stock/allocations/rules.ts";
import type {
  ReviewedAssignCommand,
  ReviewedBookingFacts,
  TransferHoldCommand,
} from "#shared/stock/allocations/wire.ts";
import { holdIntervals } from "#shared/stock/holds.ts";
import {
  KitQuantityOverflow,
  readKitQuantity,
} from "#shared/stock/kit-rollup.ts";
import type { AllocationCreateStatus } from "#shared/stock/machines.ts";
import { STOCK_ALLOCATION_ACTIVITY_NAME } from "#shared/stock/primitives.ts";
import { todayDateInTz } from "#shared/timezone.ts";

const allocTable = tables.stock_allocations;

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
  readonly transfer?: TransferHoldCommand;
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
  transfer,
}: CommitAllocationInput) => {
  if (key === undefined) return null;
  const plain = key;
  const kit = `kit:${key}`;
  const transferPlain = `transfer:${key}`;
  const transferKit = `transfer:kit:${key}`;
  const root =
    transfer !== undefined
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
    !allocationReplayMatches(prior, input) ||
    (input.transfer !== undefined &&
      !(await firstRowOn(
        tx,
        from(tables.stock_holds)
          .where({ allocationId: prior.id, id: input.transfer.holdId })
          .pick("id"),
      )))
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
  const today = todayDateInTz(timezone);
  const { activeByItem, holdsByItem, itemsById } =
    await readAllocationLiveStateOn(tx, itemIds, timezone, today, bounds);
  const rootItem = itemsById.get(input.stockItemId);
  if (rootItem === undefined) return errorResult({ code: "item_missing" });
  const { transfer } = input;
  if (transfer !== undefined) {
    const selected = holdsByItem
      .get(rootItem.id)
      ?.find((hold) => hold.id === transfer.holdId);
    const result = checkTransferHoldForItem({
      expectedRevision: transfer.revision,
      item: rootItem,
      manualHold: selected !== undefined,
      requestedQuantity: input.quantity,
      targetWindow,
    });
    if (!result.ok) return result;
    if (
      selected?.revision !== transfer.holdRevision ||
      selected.quantity !== input.quantity
    ) {
      return errorResult({ code: "stale" });
    }
  }
  const check = (item: LiveAllocationItem, requestedQuantity: number) => {
    const holds = holdIntervals(
      (holdsByItem.get(item.id) ?? []).filter(
        (hold) => hold.id !== transfer?.holdId,
      ),
    );
    const orders = activeByItem.get(item.id) ?? [];
    return checkNewAllocationForItem({
      existingActive: holds.length ? [...orders, ...holds] : orders,
      item,
      manualHold: holds.some(
        (hold) =>
          hold.quantity === item.quantity &&
          windowsOverlap(hold.window, targetWindow),
      ),
      requestedQuantity,
      targetStatus: input.status,
      targetWindow,
      today,
    });
  };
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
  input: CommitAllocationInput,
  keys: ReturnType<typeof allocationKeys>,
  itemsById: ReadonlyMap<number, LiveAllocationItem>,
) => {
  const now = nowIso();
  const row = (entry: PlannedAllocationItem, idempotencyKey: string | null) => {
    const item = requiredMapValue(itemsById, entry.itemId);
    return {
      idempotencyKey,
      item,
      listingAttendeeId: input.listingAttendeeId,
      quantity: entry.quantity,
      status: input.status,
    };
  };
  if (keys !== null && planned.length > 1) {
    // The key for each accessory needs the saved root ID.
    const [root, ...accessories] = firstOf(planned, "The kit has no root");
    const [savedRoot] = firstOf(
      await createAllocationsOn(tx, [row(root, keys.root)], now),
      "The kit has no saved root",
    );
    const children = accessories.map((entry) =>
      row(entry, accessoryKey(savedRoot.id, entry.itemId)),
    );
    const accessoryAllocations = await createAllocationsOn(tx, children, now);
    return { accessoryAllocations, savedRoot };
  }
  const rows = planned.map((entry) => row(entry, keys?.root ?? null));
  const [savedRoot, ...accessoryAllocations] = firstOf(
    await createAllocationsOn(tx, rows, now),
    "The assignment has no saved root",
  );
  return { accessoryAllocations, savedRoot };
};

const readInitialAllocationStateOn = (
  tx: TxScope,
  input: CommitAllocationInput,
  keys: ReturnType<typeof allocationKeys>,
) => {
  const priorQuery = from(allocTable)
    .where({ idempotencyKey: keys?.both ?? [] })
    .everyColumn();
  const reads = [targetBookingQuery(input), priorQuery] as const;
  return input.includeKit
    ? readWarehouseBatchOn(tx, [
        ...reads,
        kitDescendantLinksQuery(input.stockItemId),
      ])
    : readWarehouseBatchOn(tx, reads);
};

const commitActivityMessage = (
  input: CommitAllocationInput,
  sku: string,
  listingName: string,
): string =>
  input.transfer !== undefined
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
  const initial = await readInitialAllocationStateOn(tx, input, keys);
  if (!initial.ok) return initial;
  const [[booking], priors, kitLinks = []] = initial.value;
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
  const { accessoryAllocations, savedRoot } = await insertPlannedAllocationsOn(
    tx,
    planned,
    input,
    keys,
    itemsById,
  );
  if (input.transfer !== undefined) {
    const { holdId, holdRevision } = input.transfer;
    await writtenRowOn(
      tx,
      transferHoldStatement(holdId, holdRevision, savedRoot.id),
      holdId,
    );
  }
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
      ? { status: "reserved" as const, transfer: input }
      : { status: input.status }),
  });
