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
  transferManualHoldToBooking,
} from "#db/stock/allocations.ts";
import { transitionStockItem } from "#db/stock/items.ts";
import {
  bookDailySlot,
  seedDailyStockRoom,
  transitionOneAllocation,
} from "#scripts/verify-models/stock-booking-setup.ts";
import { addItem } from "#scripts/verify-models/stock-fixtures.ts";
import {
  findLinkPair,
  observeLinkTrail,
} from "#scripts/verify-models/stock-link-model.ts";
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
  | readonly ["manualCheckout" | "manualCheckIn", 1, 0]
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

  const bulk = await addItem("CHAIRS", homeId, {
    quantity: 2,
    trackingMode: "bulk",
  });
  const bookSlot = (slot: AllocSlotId, name: string) =>
    bookDailySlot(listingId, { ...SLOT_DATES[slot], name });
  const s1 = await bookSlot(1, "alice");
  const s2 = await bookSlot(2, "carol");
  const s3 = await bookSlot(3, "dave");
  return {
    attendees: [0, s1.attendeeId, s2.attendeeId, s3.attendeeId] as const,
    bulkId: bulk.id,
    slots: [0, s1.bookingId, s2.bookingId, s3.bookingId] as const,
    unitId,
  };
};

type Fixture = Awaited<ReturnType<typeof prepare>>;

const ALLOCATION_KEYS = ["stockItemId", "listingAttendeeId"] as const;

const stored = async (fixture: Fixture) => {
  const [items, allAllocs] = await readBatchPrimary([
    from(tables.stock_items).pick("id", "quantity", "revision", "status"),
    from(tables.stock_allocations).pick(
      "id",
      "idempotencyKey",
      "initialStatus",
      "listingAttendeeId",
      "revision",
      "status",
      "stockItemId",
    ),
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
  return {
    allocs,
    revision: (id: AllocItemId) =>
      id === 1 ? unitRow.revision : bulkRow.revision,
    state: {
      B1: slotStatus(fixture.bulkId, 1),
      B2: slotStatus(fixture.bulkId, 2),
      B3: slotStatus(fixture.bulkId, 3),
      BulkQty: bulkRow.quantity,
      BulkStatus: bulkRow.status,
      KeyInit: keyRow?.initialStatus ?? "none",
      TransferKey: transferKeyRow === undefined ? "none" : "transferred",
      U1: slotStatus(fixture.unitId, 1),
      U2: slotStatus(fixture.unitId, 2),
      U3: slotStatus(fixture.unitId, 3),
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

const keyedWriteOutcome = (
  res: Result<{ readonly replayed: boolean }, { readonly code: string }>,
): Result<unknown, string> =>
  !res.ok
    ? errorResult(res.error.code)
    : res.value.replayed
      ? errorResult("replayed")
      : okResult(res.value);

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
    await transferManualHoldToBooking({
      attendeeId: fixture.attendees[slot],
      expectedDates: slotExpectedDates(slot),
      expectedOrderQuantity: 1,
      idempotencyKey: options.idempotencyKey,
      includeKit: options.includeKit,
      listingAttendeeId: fixture.slots[slot],
      quantity: 1,
      revision,
      stockItemId: itemIdFor(fixture, item),
    }),
  );

const sendTransition = async (
  allocs: StoredSnapshot["allocs"],
  itemId: number,
  listingAttendeeId: number,
  event: "cancel" | "check_out" | "mark_lost" | "return",
): Promise<Result<unknown, string>> => {
  const active = requireValue(
    findLinkPair(allocs, ...ALLOCATION_KEYS, itemId, listingAttendeeId),
    "Missing active allocation",
  );
  return toCodeResult(
    await transitionOneAllocation(active.id, active.revision, event),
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

const send = async (
  fixture: Fixture,
  command: AllocCommand,
  { allocs, revision }: StoredSnapshot,
): Promise<Result<unknown, string>> => {
  const [action, item, slot] = command;
  const itemId = itemIdFor(fixture, item);
  if (slot === 0) {
    return transitionStockItem(itemId, {
      event: requireValue(ITEM_EVENTS[action], `Unknown item event ${action}`),
      revision: revision(item),
    });
  }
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
    return sendTransition(allocs, itemId, listingAttendeeId, allocEvent);
  }
  return toCodeResult(
    await allocateStockToBooking({
      listingAttendeeId,
      quantity: 1,
      status: action === "reserve" ? "reserved" : "checked_out",
      stockItemId: itemId,
    }),
  );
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
