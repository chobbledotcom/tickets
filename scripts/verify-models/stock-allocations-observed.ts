/**
 * Isolated production-DB observer for `verification/StockAllocations.tla`.
 * Creates one unit item, one bulk item (qty 2), and three dated daily booking
 * lines (Saturday, Saturday–Sunday, Sunday), then runs real allocation and
 * item commands in sequence and captures exact before/after snapshots.
 */

import { hmacHash } from "#crypto/hashing.ts";
import { createListing } from "#db/listings/records.ts";
import { readBatchPrimary } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { activeAllocationRowsQuery } from "#db/stock/allocation-guards.ts";
import { transitionStockAllocations } from "#db/stock/allocation-transitions.ts";
import { allocateStockToBooking } from "#db/stock/allocations.ts";
import { stockItemWrites, transitionStockItem } from "#db/stock/items.ts";
import {
  addItem,
  addLocation,
  itemForm,
} from "#scripts/verify-models/stock-fixtures.ts";
import { observeLinkTrail } from "#scripts/verify-models/stock-link-model.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  errorResult,
  okResult,
  type Result,
  requireSuccess,
} from "#shared/result.ts";
import { createAttendeeOrThrow } from "#test-utils/db-helpers/attendee-atomic-create.ts";
import { testListingInput } from "#test-utils/factories.ts";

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
  | readonly ["startMaint" | "finishMaint", 1, 0];

const SLOT_DATES: Readonly<
  Record<AllocSlotId, { readonly date: string; readonly durationDays: number }>
> = {
  1: { date: "2026-06-13", durationDays: 1 },
  2: { date: "2026-06-13", durationDays: 2 },
  3: { date: "2026-06-14", durationDays: 1 },
};

const prepare = async () => {
  const home = await addLocation("SITE", "");
  const unit = await addItem("TENT-01", home.id);
  const bulk = requireSuccess(
    await stockItemWrites.create({
      ...itemForm("CHAIRS", home.id, null),
      quantity: 2,
      trackingMode: "bulk",
    }),
  );
  const slug = "hire-tent";
  const listing = await createListing({
    ...testListingInput({
      bookableDays: [
        "Monday",
        "Tuesday",
        "Wednesday",
        "Thursday",
        "Friday",
        "Saturday",
        "Sunday",
      ],
      customisableDays: true,
      durationDays: 3,
      listingType: "daily",
      maxAttendees: 10,
      name: "Hire Tent",
    }),
    slug,
    slugIndex: await hmacHash(slug),
  });

  const bookSlot = async (slot: AllocSlotId, name: string): Promise<number> => {
    const spec = SLOT_DATES[slot];
    const attendee = await createAttendeeOrThrow({
      allowOverbook: true,
      bookings: [
        {
          date: spec.date,
          durationDays: spec.durationDays,
          listingId: listing.id,
          quantity: 1,
        },
      ],
      email: `${name}@example.test`,
      name,
      source: "admin",
    });
    const [rows] = await readBatchPrimary([
      from(tables.listing_attendees)
        .where({ attendeeId: attendee.id })
        .pick("id"),
    ]);
    return requireValue(rows[0], "Missing booking line").id;
  };

  const s1 = await bookSlot(1, "alice");
  const s2 = await bookSlot(2, "carol");
  const s3 = await bookSlot(3, "dave");
  return {
    bulkId: bulk.id,
    slots: [0, s1, s2, s3] as const,
    unitId: unit.id,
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

const findActiveSlot = <
  Row extends {
    readonly listingAttendeeId: number;
    readonly stockItemId: number;
  },
>(
  rows: readonly Row[],
  fixture: Fixture,
  itemId: number,
  slot: AllocSlotId,
): Row | undefined =>
  rows.find(
    (row) =>
      row.stockItemId === itemId &&
      row.listingAttendeeId === fixture.slots[slot],
  );

const stored = async (fixture: Fixture) => {
  const [items, allocs] = await readBatchPrimary([
    from(tables.stock_items).pick("id", "quantity", "revision", "status"),
    activeAllocationsQuery(),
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
    findActiveSlot(allocs, fixture, itemId, slot)?.status ?? "none";
  return {
    revision: () => unitRow.revision,
    state: {
      B1: slotStatus(fixture.bulkId, 1),
      B2: slotStatus(fixture.bulkId, 2),
      B3: slotStatus(fixture.bulkId, 3),
      BulkQty: bulkRow.quantity,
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

const activeAllocationFor = async (
  fixture: Fixture,
  itemId: number,
  slot: AllocSlotId,
) => {
  const [rows] = await readBatchPrimary([activeAllocationsQuery()]);
  return findActiveSlot(rows, fixture, itemId, slot);
};

const ALLOCATION_EVENTS = {
  cancelAlloc: "cancel",
  checkOut: "check_out",
  markLost: "mark_lost",
  returnAlloc: "return",
} as const;

const isMaintCommand = (
  command: AllocCommand,
): command is readonly ["startMaint" | "finishMaint", 1, 0] =>
  command[0] === "startMaint" || command[0] === "finishMaint";

const send = async (
  fixture: Fixture,
  command: AllocCommand,
  revision: (id: AllocItemId) => number,
): Promise<Result<unknown, string>> => {
  if (isMaintCommand(command)) {
    return transitionStockItem(fixture.unitId, {
      event:
        command[0] === "startMaint"
          ? "start_maintenance"
          : "finish_maintenance",
      revision: revision(1),
    });
  }
  const [action, item, slot] = command;
  const itemId = item === 1 ? fixture.unitId : fixture.bulkId;
  if (action === "reserve" || action === "checkoutNow") {
    return toCodeResult(
      await allocateStockToBooking({
        listingAttendeeId: fixture.slots[slot],
        quantity: 1,
        status: action === "reserve" ? "reserved" : "checked_out",
        stockItemId: itemId,
      }),
    );
  }
  const active = requireValue(
    await activeAllocationFor(fixture, itemId, slot),
    "Missing active allocation",
  );
  return toCodeResult(
    await transitionStockAllocations({
      event: ALLOCATION_EVENTS[action],
      targets: [{ id: active.id, revision: active.revision }],
    }),
  );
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
