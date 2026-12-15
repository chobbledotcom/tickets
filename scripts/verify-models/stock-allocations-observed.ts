/**
 * Isolated production-DB observer for `verification/StockAllocations.tla`.
 * Creates one unit item, one bulk item (qty 2), and three dated daily booking
 * lines (Saturday, Saturday–Sunday, Sunday), then runs real allocation,
 * idempotency-replay, and item maintenance commands in sequence and captures
 * exact before/after snapshots.
 */

import { readBatchPrimary } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { activeAllocationRowsQuery } from "#db/stock/allocation-guards.ts";
import { transitionStockAllocations } from "#db/stock/allocation-transitions.ts";
import { allocateStockToBooking } from "#db/stock/allocations.ts";
import { stockItemWrites, transitionStockItem } from "#db/stock/items.ts";
import {
  bookDailySlot,
  seedDailyStockRoom,
} from "#scripts/verify-models/stock-booking-setup.ts";
import { itemForm } from "#scripts/verify-models/stock-fixtures.ts";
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

export type AllocItemId = 1 | 2;
export type AllocSlotId = 1 | 2 | 3;

export type AllocCommand =
  | readonly [
      (
        | "reserve"
        | "checkoutNow"
        | "checkOut"
        | "returnAlloc"
        | "cancelAlloc"
        | "markLost"
      ),
      AllocItemId,
      AllocSlotId,
    ]
  | readonly ["startMaint" | "finishMaint", AllocItemId, 0]
  | readonly ["reserveKey" | "replayReserved" | "replayCheckedOut", 1, 1];

const REPLAY_KEY = "tla-slot-1-reserve";

const SLOT_DATES: Readonly<
  Record<AllocSlotId, { readonly date: string; readonly durationDays: number }>
> = {
  1: { date: "2026-06-13", durationDays: 1 },
  2: { date: "2026-06-13", durationDays: 2 },
  3: { date: "2026-06-14", durationDays: 1 },
};

const prepare = async () => {
  const { homeId, listingId, unitId } = await seedDailyStockRoom({
    customisableDays: true,
    durationDays: 3,
    name: "Hire Tent",
    slug: "hire-tent",
  });
  const bulk = requireSuccess(
    await stockItemWrites.create({
      ...itemForm("CHAIRS", homeId, null),
      quantity: 2,
      trackingMode: "bulk",
    }),
  );
  const bookSlot = async (slot: AllocSlotId, name: string): Promise<number> =>
    (await bookDailySlot(listingId, { ...SLOT_DATES[slot], name })).bookingId;
  const s1 = await bookSlot(1, "alice");
  const s2 = await bookSlot(2, "carol");
  const s3 = await bookSlot(3, "dave");
  return {
    bulkId: bulk.id,
    slots: [0, s1, s2, s3] as const,
    unitId,
  };
};

type Fixture = Awaited<ReturnType<typeof prepare>>;

const activeAllocationsQuery = () =>
  activeAllocationRowsQuery().pick(
    "id",
    "listingAttendeeId",
    "revision",
    "status",
    "stockItemId",
  );

const ALLOCATION_KEYS = ["stockItemId", "listingAttendeeId"] as const;

const stored = async (fixture: Fixture) => {
  const [items, allocs, keyRows] = await readBatchPrimary([
    from(tables.stock_items).pick("id", "quantity", "revision", "status"),
    activeAllocationsQuery(),
    from(tables.stock_allocations)
      .where({ idempotencyKey: REPLAY_KEY })
      .pick("initialStatus"),
  ]);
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
    revision: (id: AllocItemId) =>
      id === 1 ? unitRow.revision : bulkRow.revision,
    state: {
      B1: slotStatus(fixture.bulkId, 1),
      B2: slotStatus(fixture.bulkId, 2),
      B3: slotStatus(fixture.bulkId, 3),
      BulkQty: bulkRow.quantity,
      BulkStatus: bulkRow.status,
      KeyInit: keyRows[0]?.initialStatus ?? "none",
      U1: slotStatus(fixture.unitId, 1),
      U2: slotStatus(fixture.unitId, 2),
      U3: slotStatus(fixture.unitId, 3),
      UnitStatus: unitRow.status,
    },
  };
};

const toCodeResult = <Value>(
  result: Result<Value, { readonly code: string }>,
): Result<Value, string> =>
  result.ok ? okResult(result.value) : errorResult(result.error.code);

const ALLOCATION_EVENTS = {
  cancelAlloc: "cancel",
  checkOut: "check_out",
  markLost: "mark_lost",
  returnAlloc: "return",
} as const;

const isMaintCommand = (
  command: AllocCommand,
): command is readonly ["startMaint" | "finishMaint", AllocItemId, 0] =>
  command[0] === "startMaint" || command[0] === "finishMaint";

const itemIdFor = (fixture: Fixture, item: AllocItemId): number =>
  item === 1 ? fixture.unitId : fixture.bulkId;

const sendKeyedAlloc = async (
  itemId: number,
  listingAttendeeId: number,
  status: "checked_out" | "reserved",
): Promise<Result<unknown, string>> => {
  const res = await allocateStockToBooking({
    idempotencyKey: REPLAY_KEY,
    listingAttendeeId,
    quantity: 1,
    status,
    stockItemId: itemId,
  });
  if (!res.ok) return errorResult(res.error.code);
  return res.value.replayed ? errorResult("replayed") : okResult(res.value);
};

const sendTransition = async (
  itemId: number,
  listingAttendeeId: number,
  event: (typeof ALLOCATION_EVENTS)[keyof typeof ALLOCATION_EVENTS],
): Promise<Result<unknown, string>> => {
  const [rows] = await readBatchPrimary([activeAllocationsQuery()]);
  const active = requireValue(
    findLinkPair(rows, ...ALLOCATION_KEYS, itemId, listingAttendeeId),
    "Missing active allocation",
  );
  return toCodeResult(
    await transitionStockAllocations({
      event,
      targets: [{ id: active.id, revision: active.revision }],
    }),
  );
};

const send = async (
  fixture: Fixture,
  command: AllocCommand,
  revision: (id: AllocItemId) => number,
): Promise<Result<unknown, string>> => {
  const itemId = itemIdFor(fixture, command[1]);
  if (isMaintCommand(command)) {
    return transitionStockItem(itemId, {
      event:
        command[0] === "startMaint"
          ? "start_maintenance"
          : "finish_maintenance",
      revision: revision(command[1]),
    });
  }
  const [action, , slot] = command;
  const listingAttendeeId = fixture.slots[slot];
  if (
    action === "reserveKey" ||
    action === "replayReserved" ||
    action === "replayCheckedOut"
  ) {
    return sendKeyedAlloc(
      itemId,
      listingAttendeeId,
      action === "replayCheckedOut" ? "checked_out" : "reserved",
    );
  }
  if (action === "reserve" || action === "checkoutNow") {
    return toCodeResult(
      await allocateStockToBooking({
        listingAttendeeId,
        quantity: 1,
        status: action === "reserve" ? "reserved" : "checked_out",
        stockItemId: itemId,
      }),
    );
  }
  return sendTransition(itemId, listingAttendeeId, ALLOCATION_EVENTS[action]);
};

export const observeAllocations = observeLinkTrail<
  Fixture,
  AllocCommand,
  Awaited<ReturnType<typeof stored>>["state"],
  AllocItemId,
  never,
  { readonly action: string; readonly item: number; readonly slot: number }
>({
  fieldsOf: ([action, item, slot]) => ({ action, item, slot }),
  prepare,
  send,
  stored,
});
