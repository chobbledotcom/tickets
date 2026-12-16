/**
 * Isolated production-DB observer for `verification/StockAllocations.tla`.
 * Creates one unit item (with one missing required accessory), one bulk item
 * (qty 2), and three dated daily booking lines (Saturday, Saturday–Sunday,
 * Sunday), then runs real allocation, manual-hold transfer, idempotency-replay,
 * and item status commands in sequence and captures exact before/after snapshots.
 */

import { FakeTime } from "@std/testing/time";
import { readBatchPrimary } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { attachStockItemAccessory } from "#db/stock/accessories.ts";
import {
  allocateStockToBooking,
  commitReviewedStockAssignment,
} from "#db/stock/allocations/writes.ts";
import { transitionStockItem } from "#db/stock/items.ts";
import { lazyRef, requiredMapValue } from "#fp";
import {
  isMoveAction,
  MOVE_KEY,
  type MoveAction,
  sendObservedMove,
  storedMoveReceiptTag,
} from "#scripts/verify-models/stock/allocations-moves.ts";
import {
  bookDailySlot,
  seedDailyStockRoom,
  transitionOneAllocation,
} from "#scripts/verify-models/stock/booking-setup.ts";
import {
  addItem,
  addLocation,
  keyedWriteOutcome,
} from "#scripts/verify-models/stock/fixtures.ts";
import {
  findLinkPair,
  observeLinkTrail,
} from "#scripts/verify-models/stock/link-model.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  errorResult,
  okResult,
  type Result,
  requireSuccess,
} from "#shared/result.ts";
import {
  isAllocationActive,
  type StockItemEvent,
} from "#shared/stock/machines.ts";
import { parseDateString } from "#shared/validation/date-string.ts";

type AllocItemId = 1 | 2;
type AllocSlotId = 1 | 2 | 3;

export type AllocCommand =
  | readonly [
      (
        | "reserve"
        | "checkoutNow"
        | "checkOut"
        | "returnAlloc"
        | "cancelAlloc"
        | "markLost"
        | "transferHold"
      ),
      AllocItemId,
      AllocSlotId,
    ]
  | readonly [
      "startMaint" | "finishMaint" | "manualReserve" | "manualRelease",
      AllocItemId,
      0,
    ]
  | readonly ["manualCheckout" | "manualCheckIn" | MoveAction, 1, 0]
  | readonly ["staleMarkLost" | "returnAfterLost", 2, 1]
  | readonly [
      (
        | "reserveKey"
        | "replayReserved"
        | "replayCheckedOut"
        | "transferHoldFailKit"
        | "transferHoldKey"
        | "replayTransfer"
      ),
      1,
      1,
    ];

const REPLAY_KEY = "tla-slot-1-reserve";
const TRANSFER_KEY = "tla-slot-1-transfer";
const STORED_TRANSFER_KEY = `transfer:${TRANSFER_KEY}`;

const SLOT_DATES: Readonly<
  Record<
    AllocSlotId,
    {
      readonly date: string;
      readonly durationDays: number;
      readonly endDay: string;
    }
  >
> = {
  1: { date: "2026-06-13", durationDays: 1, endDay: "2026-06-14" },
  2: { date: "2026-06-13", durationDays: 2, endDay: "2026-06-15" },
  3: { date: "2026-06-14", durationDays: 1, endDay: "2026-06-15" },
};

const slotExpectedDates = (slot: AllocSlotId) => ({
  endDay: requireValue(
    parseDateString(SLOT_DATES[slot].endDay),
    "Valid endDay",
  ),
  startDay: requireValue(
    parseDateString(SLOT_DATES[slot].date),
    "Valid startDay",
  ),
});

const prepare = async () => {
  const { homeId, listingId, unitId } = await seedDailyStockRoom({
    customisableDays: true,
    durationDays: 3,
    name: "Hire Tent",
    slug: "hire-tent",
  });
  const missingPeg = await addItem("PEG-01", homeId, { itemKind: "accessory" });
  requireSuccess(
    await attachStockItemAccessory(unitId, {
      accessoryItemId: missingPeg.id,
      packedInsideParent: false,
      quantityRequired: 1,
      requiredInKit: true,
    }),
  );
  requireSuccess(
    await transitionStockItem(missingPeg.id, {
      event: "report_missing",
      revision: missingPeg.revision,
    }),
  );

  const binB2 = await addLocation("B2", "SITE");
  const binB3 = await addLocation("B3", "SITE");
  const locTags = new Map<number, string>([
    [homeId, "home"],
    [binB2.id, "b2"],
    [binB3.id, "b3"],
  ]);
  const bulk = await addItem("CHAIRS", homeId, {
    quantity: 2,
    trackingMode: "bulk",
  });
  const bookSlot = (slot: AllocSlotId, name: string) =>
    bookDailySlot(listingId, { ...SLOT_DATES[slot], name });
  const s1 = await bookSlot(1, "alice");
  const s2 = await bookSlot(2, "carol");
  const s3 = await bookSlot(3, "dave");
  const [getB1State, setB1State] = lazyRef<
    readonly [number, number, number, number]
  >(() => [0, 0, 0, 0]);
  return {
    attendees: [0, s1.attendeeId, s2.attendeeId, s3.attendeeId] as const,
    binB2Id: binB2.id,
    binB3Id: binB3.id,
    bulkId: bulk.id,
    getB1State,
    locTag: (id: number) => requiredMapValue(locTags, id),
    setB1State,
    slots: [0, s1.bookingId, s2.bookingId, s3.bookingId] as const,
    unitId,
  };
};

type Fixture = Awaited<ReturnType<typeof prepare>>;

const ALLOCATION_KEYS = ["stockItemId", "listingAttendeeId"] as const;

const stored = async (fixture: Fixture) => {
  const [items, allAllocs, moveRows] = await readBatchPrimary([
    from(tables.stock_items).pick(
      "id",
      "locationId",
      "quantity",
      "revision",
      "status",
    ),
    from(tables.stock_allocations).pick(
      "id",
      "idempotencyKey",
      "initialStatus",
      "listingAttendeeId",
      "revision",
      "status",
      "stockItemId",
    ),
    from(tables.stock_movements)
      .where({ idempotencyKey: MOVE_KEY })
      .pick("receiptJson"),
  ]);
  const allocs = allAllocs.filter(isAllocationActive);
  const keyRow = allAllocs.find((row) => row.idempotencyKey === REPLAY_KEY);
  const transferKeyRow = allAllocs.find(
    (row) => row.idempotencyKey === STORED_TRANSFER_KEY,
  );
  const unitRow = requireValue(
    items.find((row) => row.id === fixture.unitId),
    "Missing unit item",
  );
  const bulkRow = requireValue(
    items.find((row) => row.id === fixture.bulkId),
    "Missing bulk item",
  );
  const slotStatus = (itemId: number, slot: AllocSlotId): string =>
    findLinkPair(allocs, ...ALLOCATION_KEYS, itemId, fixture.slots[slot])
      ?.status ?? "none";
  const [b1aId, b1bId] = fixture.getB1State();
  const statusById = (id: number): string =>
    allocs.find((row) => row.id === id)?.status ?? "none";
  const moveReceipt = storedMoveReceiptTag(
    moveRows[0]?.receiptJson,
    fixture.locTag,
  );
  return {
    allocs,
    revision: (id: AllocItemId) =>
      id === 1 ? unitRow.revision : bulkRow.revision,
    state: {
      B1: statusById(b1aId),
      B1b: statusById(b1bId),
      B2: slotStatus(fixture.bulkId, 2),
      B3: slotStatus(fixture.bulkId, 3),
      BulkQty: bulkRow.quantity,
      BulkStatus: bulkRow.status,
      KeyInit: keyRow?.initialStatus ?? "none",
      MoveReceipt: moveReceipt,
      TransferKey: transferKeyRow === undefined ? "none" : "transferred",
      U1: slotStatus(fixture.unitId, 1),
      U2: slotStatus(fixture.unitId, 2),
      U3: slotStatus(fixture.unitId, 3),
      UnitLoc: fixture.locTag(unitRow.locationId),
      UnitStatus: unitRow.status,
    },
  };
};

type StoredSnapshot = Awaited<ReturnType<typeof stored>>;

const toCodeResult = <Value>(
  result: Result<Value, { readonly code: string }>,
): Result<Value, string> =>
  result.ok ? okResult(result.value) : errorResult(result.error.code);

const ALLOCATION_EVENTS: Readonly<
  Partial<
    Record<AllocCommand[0], "cancel" | "check_out" | "mark_lost" | "return">
  >
> = {
  cancelAlloc: "cancel",
  checkOut: "check_out",
  markLost: "mark_lost",
  returnAlloc: "return",
};

const ITEM_EVENTS: Readonly<Partial<Record<AllocCommand[0], StockItemEvent>>> =
  {
    finishMaint: "finish_maintenance",
    manualCheckIn: "check_in",
    manualCheckout: "check_out",
    manualRelease: "release",
    manualReserve: "reserve",
    startMaint: "start_maintenance",
  };

const itemIdFor = (fixture: Fixture, item: AllocItemId): number =>
  item === 1 ? fixture.unitId : fixture.bulkId;

const sendKeyedAlloc = async (
  itemId: number,
  listingAttendeeId: number,
  status: "checked_out" | "reserved",
): Promise<Result<unknown, string>> =>
  keyedWriteOutcome(
    await allocateStockToBooking({
      idempotencyKey: REPLAY_KEY,
      listingAttendeeId,
      quantity: 1,
      status,
      stockItemId: itemId,
    }),
  );

const sendTransfer = async (
  fixture: Fixture,
  item: AllocItemId,
  slot: AllocSlotId,
  revision: number,
  options: { readonly idempotencyKey: string; readonly includeKit: boolean },
): Promise<Result<unknown, string>> =>
  keyedWriteOutcome(
    await commitReviewedStockAssignment({
      attendeeId: fixture.attendees[slot],
      expectedDates: slotExpectedDates(slot),
      expectedOrderQuantity: 1,
      idempotencyKey: options.idempotencyKey,
      includeKit: options.includeKit,
      kind: "transfer_hold",
      listingAttendeeId: fixture.slots[slot],
      quantity: 1,
      revision,
      stockItemId: itemIdFor(fixture, item),
    }),
  );

type ActiveTransitionTarget = {
  readonly allocs: StoredSnapshot["allocs"];
  readonly event: "cancel" | "check_out" | "mark_lost" | "return";
  readonly fixture: Fixture;
  readonly itemId: number;
  readonly listingAttendeeId: number;
};

const targetActiveAllocation = ({
  allocs,
  event,
  fixture,
  itemId,
  listingAttendeeId,
}: ActiveTransitionTarget) => {
  if (itemId === fixture.bulkId && listingAttendeeId === fixture.slots[1]) {
    const [b1aId, b1bId] = fixture.getB1State();
    const rowA = allocs.find((row) => row.id === b1aId);
    const rowB = allocs.find((row) => row.id === b1bId);
    const wantStatus =
      event === "return" || event === "mark_lost" ? "checked_out" : "reserved";
    const matched =
      [rowA, rowB].find((row) => row?.status === wantStatus) ?? rowA;
    return requireValue(matched, "Missing bulk slot 1 claim");
  }
  return requireValue(
    findLinkPair(allocs, ...ALLOCATION_KEYS, itemId, listingAttendeeId),
    "Missing active allocation",
  );
};

const sendTransition = async (
  target: ActiveTransitionTarget,
): Promise<Result<unknown, string>> => {
  const active = targetActiveAllocation(target);
  const res = await transitionOneAllocation(
    active.id,
    active.revision,
    target.event,
  );
  if (
    res.ok &&
    target.event === "mark_lost" &&
    target.itemId === target.fixture.bulkId
  ) {
    const [b1aId, b1bId] = target.fixture.getB1State();
    target.fixture.setB1State([b1aId, b1bId, active.id, active.revision]);
  }
  return toCodeResult(res);
};

const recordBulkSlot1Id = (
  fixture: Fixture,
  allocs: StoredSnapshot["allocs"],
  newId: number,
): void => {
  const [b1aId, b1bId, lostId, lostRev] = fixture.getB1State();
  const aLive = allocs.some((row) => row.id === b1aId);
  fixture.setB1State(
    aLive ? [b1aId, newId, lostId, lostRev] : [newId, b1bId, lostId, lostRev],
  );
};

const KEYED_ALLOC_STATUS: Readonly<
  Partial<Record<AllocCommand[0], "checked_out" | "reserved">>
> = {
  replayCheckedOut: "checked_out",
  replayReserved: "reserved",
  reserveKey: "reserved",
};

const TRANSFER_CONFIG: Readonly<
  Partial<
    Record<
      AllocCommand[0],
      { readonly includeKit: boolean; readonly keyed: boolean }
    >
  >
> = {
  replayTransfer: { includeKit: false, keyed: true },
  transferHold: { includeKit: false, keyed: false },
  transferHoldFailKit: { includeKit: true, keyed: false },
  transferHoldKey: { includeKit: false, keyed: true },
};

const sendNewAllocation = async (
  fixture: Fixture,
  allocs: StoredSnapshot["allocs"],
  item: AllocItemId,
  slot: AllocSlotId,
  action: "checkoutNow" | "reserve",
): Promise<Result<unknown, string>> => {
  const res = await allocateStockToBooking({
    listingAttendeeId: fixture.slots[slot],
    quantity: 1,
    status: action === "reserve" ? "reserved" : "checked_out",
    stockItemId: itemIdFor(fixture, item),
  });
  if (res.ok && item === 2 && slot === 1) {
    recordBulkSlot1Id(fixture, allocs, res.value.allocation.id);
  }
  return toCodeResult(res);
};

const sendSlotCommand = (
  fixture: Fixture,
  [action, item, slot]: readonly [AllocCommand[0], AllocItemId, AllocSlotId],
  { allocs, revision }: StoredSnapshot,
): Promise<Result<unknown, string>> => {
  const itemId = itemIdFor(fixture, item);
  const listingAttendeeId = fixture.slots[slot];
  const keyedStatus = KEYED_ALLOC_STATUS[action];
  if (keyedStatus !== undefined) {
    return sendKeyedAlloc(itemId, listingAttendeeId, keyedStatus);
  }
  const transfer = TRANSFER_CONFIG[action];
  if (transfer !== undefined) {
    return sendTransfer(fixture, item, slot, revision(item), {
      idempotencyKey: transfer.keyed ? TRANSFER_KEY : crypto.randomUUID(),
      includeKit: transfer.includeKit,
    });
  }
  const allocEvent = ALLOCATION_EVENTS[action];
  if (allocEvent !== undefined) {
    return sendTransition({
      allocs,
      event: allocEvent,
      fixture,
      itemId,
      listingAttendeeId,
    });
  }
  return sendNewAllocation(
    fixture,
    allocs,
    item,
    slot,
    action === "reserve" ? "reserve" : "checkoutNow",
  );
};

const send = async (
  fixture: Fixture,
  command: AllocCommand,
  snapshot: StoredSnapshot,
): Promise<Result<unknown, string>> => {
  const [action, item, slot] = command;
  if (isMoveAction(action)) {
    return sendObservedMove(fixture, action, snapshot.revision(1));
  }
  if (slot === 0) {
    return transitionStockItem(itemIdFor(fixture, item), {
      event: requireValue(ITEM_EVENTS[action], `Unknown item event ${action}`),
      revision: snapshot.revision(item),
    });
  }
  if (action === "staleMarkLost" || action === "returnAfterLost") {
    const [, , lostId, lostRev] = fixture.getB1State();
    return toCodeResult(
      await transitionOneAllocation(
        lostId,
        lostRev,
        action === "staleMarkLost" ? "mark_lost" : "return",
      ),
    );
  }
  return sendSlotCommand(fixture, [action, item, slot], snapshot);
};

const observeRaw = observeLinkTrail({
  fieldsOf: ([action, item, slot]: AllocCommand) => ({ action, item, slot }),
  prepare,
  send,
  stored,
});

/** Pin site date to Friday before Saturday/Sunday slots so early handovers on
 *  Sunday are observed against Saturday reservations. */
export const observeAllocations = async (commands: readonly AllocCommand[]) => {
  using _clock = new FakeTime("2026-06-12T10:00:00.000Z");
  return await observeRaw(commands);
};
