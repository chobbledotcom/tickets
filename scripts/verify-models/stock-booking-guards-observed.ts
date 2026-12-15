/**
 * Isolated production-DB observer for `verification/StockBookingGuards.tla`.
 * Exercises real `allocateStockToBooking`, `transitionStockAllocations`,
 * `listingRecord.update`, `applyAttendeeAtomicEdit`, stale `buildAttendeeEditBatch`,
 * `deleteAttendee`, and `applyAttendeeMerge` in sequence and records exact
 * before/after state snapshots.
 */

import { hmacHash } from "#crypto/hashing.ts";
import { importPrivateKey } from "#crypto/hybrid.ts";
import type {
  DesiredListingLine,
  ListingAttendeeRow,
} from "#db/attendee-types.ts";
import {
  applyAttendeeAtomicEdit,
  buildAttendeeEditBatch,
  lineKeyFromBooking,
} from "#db/attendees/atomic-update.ts";
import { deleteAttendee } from "#db/attendees/delete.ts";
import { LISTING_ATTENDEE_ROW_COLS } from "#db/attendees/queries.ts";
import { queryAllPrimary, withTransaction } from "#db/client.ts";
import { readBatchPrimary } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";
import { transitionStockAllocations } from "#db/stock/allocation-transitions.ts";
import { allocateStockToBooking } from "#db/stock/allocations.ts";
import { byId, lazyRef, requiredMapValue } from "#fp";
import {
  bookDailySlot,
  installModelOwnerKey,
  seedDailyStockRoom,
} from "#scripts/verify-models/stock-booking-setup.ts";
import { observeLinkTrail } from "#scripts/verify-models/stock-link-model.ts";
import { VALID_DAY_NAMES } from "#shared/day-names.ts";
import {
  applyAttendeeMerge,
  buildAttendeeMergeDiff,
} from "#shared/merge/attendee-merge.ts";
import { listingRecord } from "#shared/records/listings.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  errorResult,
  okResult,
  type Result,
  requireSuccess,
} from "#shared/result.ts";
import { testListingInput } from "#test-utils/factories.ts";

export type GuardAction =
  | "reserveA1"
  | "checkoutA1"
  | "returnA1"
  | "cancelA2"
  | "editDuration2"
  | "editA1Date"
  | "editA1QtyUp"
  | "captureStaleA1"
  | "staleQtyEdit"
  | "staleDateEdit"
  | "deleteA1"
  | "mergeA1IntoA2";

export type GuardCommand = readonly [GuardAction, number];

const SAT = "2026-06-13";
const SUN = "2026-06-14";

const daySpanOf = (row: {
  readonly endAt: string | null;
  readonly startAt: string | null;
}): number => {
  const start = requireValue(row.startAt, "Expected dated booking start");
  const end = requireValue(row.endAt, "Expected dated booking end");
  return Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000);
};

const prepare = async () => {
  const privateKey = await installModelOwnerKey();
  const { listingId, unitId } = await seedDailyStockRoom({
    customisableDays: false,
    durationDays: 1,
    name: "Guard Tent",
    slug: "guard-tent",
  });
  const a1 = await bookDailySlot(listingId, {
    date: SAT,
    durationDays: 1,
    name: "alice",
  });
  const a2 = await bookDailySlot(listingId, {
    date: SUN,
    durationDays: 1,
    name: "bob",
  });
  const initRes = requireSuccess(
    await allocateStockToBooking({
      listingAttendeeId: a2.bookingId,
      quantity: 1,
      status: "reserved",
      stockItemId: unitId,
    }),
  );
  const [getA1AllocId, setA1AllocId] = lazyRef(() => 0);
  const [getStaleRows, setStaleRows] = lazyRef<Map<
    string,
    ListingAttendeeRow
  > | null>(() => null);
  return {
    a1,
    a2,
    a2AllocId: initRes.allocation.id,
    getA1AllocId,
    getStaleRows,
    listingId,
    privateKey: await importPrivateKey(privateKey),
    setA1AllocId,
    setStaleRows,
    unitId,
  };
};

type GuardFixture = Awaited<ReturnType<typeof prepare>>;
type RevisionLookup = (id: number) => number;
type GuardResult = Promise<Result<unknown, string>>;
type EditRunner = (
  fixture: GuardFixture,
  overrides: Partial<DesiredListingLine>,
) => GuardResult;

const stored = async (fixture: GuardFixture) => {
  const [attendees, bookingRows, allocs, listings] = await readBatchPrimary([
    from(tables.attendees).where({ id: fixture.a1.attendeeId }).pick("id"),
    from(tables.listing_attendees)
      .where({ attendeeId: fixture.a1.attendeeId })
      .pick("endAt", "id", "quantity", "startAt"),
    from(tables.stock_allocations).pick(
      "id",
      "listingAttendeeId",
      "revision",
      "status",
    ),
    from(tables.listings).where({ id: fixture.listingId }).pick("durationDays"),
  ]);
  const ownerRows = await queryAllPrimary<{
    readonly attendee_id: number;
    readonly id: number;
  }>(sql`SELECT a.id, la.attendee_id
         FROM stock_allocations AS a
         JOIN listing_attendees AS la ON la.id = a.listing_attendee_id`);
  const orphanRows = await queryAllPrimary<{ readonly id: number }>(
    sql`SELECT a.id FROM stock_allocations AS a
        LEFT JOIN listing_attendees AS la ON la.id = a.listing_attendee_id
        WHERE la.id IS NULL`,
  );
  const a1AllocId = fixture.getA1AllocId();
  const a1Row = bookingRows[0];
  const a1Alloc = allocs.find((row) => row.id === a1AllocId);
  const a2Alloc = allocs.find((row) => row.id === fixture.a2AllocId);
  const ownerRow = ownerRows.find((row) => row.id === a1AllocId);
  const allocOwner =
    ownerRow === undefined
      ? 0
      : ownerRow.attendee_id === fixture.a1.attendeeId
        ? 1
        : 2;
  const allocById = byId(allocs);
  const listing = requireValue(listings[0], "Missing fixture listing");
  return {
    revision: (id: number) => requiredMapValue(allocById, id).revision,
    state: {
      A1Alloc: a1Alloc?.status ?? "none",
      A1Days: a1Row ? daySpanOf(a1Row) : 0,
      A1Exists: attendees.length > 0,
      A1Qty: a1Row?.quantity ?? 0,
      A2Alloc: a2Alloc?.status === "reserved" ? "reserved" : "none",
      AllocOwner: allocOwner,
      Duration: listing.durationDays,
      OrphanAllocs: orphanRows.length,
      StalePinned: fixture.getStaleRows() !== null,
    },
  };
};

const a1Pii = {
  address: "",
  email: "alice@example.test",
  lat: "",
  lng: "",
  name: "alice",
  payment_id: "",
  phone: "",
  special_instructions: "",
  ticket_token: "guard-a1",
};

const transitionOne = async (
  allocId: number,
  event: "cancel" | "check_out" | "return",
  revision: RevisionLookup,
): GuardResult =>
  okResult(
    requireSuccess(
      await transitionStockAllocations({
        event,
        targets: [{ id: allocId, revision: revision(allocId) }],
      }),
    ),
  );

const a1Transition =
  (event: "check_out" | "return") =>
  (fixture: GuardFixture, revision: RevisionLookup): GuardResult =>
    transitionOne(fixture.getA1AllocId(), event, revision);

const liveBookingRows = (attendeeId: number) =>
  queryAllPrimary<ListingAttendeeRow>(
    sql`SELECT ${LISTING_ATTENDEE_ROW_COLS} FROM listing_attendees WHERE attendee_id = ${attendeeId}`,
  );

const desiredFromRow = (
  row: ListingAttendeeRow,
  overrides: Partial<DesiredListingLine>,
): DesiredListingLine => ({
  date: requireValue(row.start_at, "Expected booking start_at").slice(0, 10),
  durationDays: 1,
  exists: true,
  key: lineKeyFromBooking(row),
  listingId: row.listing_id,
  packageGroupId: row.package_group_id,
  parentListingId: row.parent_listing_id,
  quantity: row.quantity,
  ...overrides,
});

const runStaleEdit: EditRunner = async (fixture, overrides) => {
  const staleMap = requireValue(fixture.getStaleRows(), "No stale snapshot");
  const staleRow = requireValue(
    [...staleMap.values()][0],
    "Empty stale snapshot",
  );
  const stmts = buildAttendeeEditBatch(
    fixture.a1.attendeeId,
    [desiredFromRow(staleRow, overrides)],
    staleMap,
    { allowOverbook: true, removedLineAnswers: "refuse" },
  );
  try {
    await withTransaction((tx) => tx.batch(stmts));
    return okResult(undefined);
  } catch {
    return errorResult("stale");
  }
};

const runGuardedMove = async (run: () => Promise<unknown>): GuardResult => {
  try {
    await run();
    return okResult(undefined);
  } catch (error) {
    const label = requireValue(String(error).split(":")[0], "Error label");
    return errorResult(label);
  }
};

const runEditA1: EditRunner = async (fixture, overrides) => {
  const rows = await liveBookingRows(fixture.a1.attendeeId);
  const live = requireValue(rows[0], "Missing A1 booking row");
  const res = await applyAttendeeAtomicEdit(
    fixture.a1.attendeeId,
    a1Pii,
    [desiredFromRow(live, overrides)],
    { allowOverbook: true },
  );
  return res.success ? okResult(res) : errorResult(res.reason);
};

const runMergeA1IntoA2 = async (fixture: GuardFixture): GuardResult => {
  const [sourceBookings, targetBookings] = await Promise.all([
    liveBookingRows(fixture.a1.attendeeId),
    liveBookingRows(fixture.a2.attendeeId),
  ]);
  const targetPii = {
    address: "",
    email: "bob@example.test",
    name: "bob",
    phone: "",
    special_instructions: "",
  };
  const diff = await buildAttendeeMergeDiff(
    {
      sourceBookings,
      sourceId: fixture.a1.attendeeId,
      sourcePii: a1Pii,
      targetBookings,
      targetId: fixture.a2.attendeeId,
      targetPii,
    },
    [],
  );
  return runGuardedMove(() =>
    applyAttendeeMerge({
      decision: {
        answers: {},
        bookings: {},
        money: {},
        pii: {
          address: "target",
          email: "target",
          name: "target",
          phone: "target",
          special_instructions: "target",
        },
        version: diff.version,
      },
      diff,
      privateKey: fixture.privateKey,
      sourceId: fixture.a1.attendeeId,
      targetId: fixture.a2.attendeeId,
      updateTargetPii: () => Promise.resolve(),
    }),
  );
};

const GUARD_HANDLERS: Readonly<
  Record<
    GuardAction,
    (fixture: GuardFixture, revision: RevisionLookup) => GuardResult
  >
> = {
  cancelA2: (fixture, revision) =>
    transitionOne(fixture.a2AllocId, "cancel", revision),
  captureStaleA1: async (fixture) => {
    const rows = await liveBookingRows(fixture.a1.attendeeId);
    fixture.setStaleRows(
      new Map(rows.map((row) => [lineKeyFromBooking(row), row])),
    );
    return okResult(undefined);
  },
  checkoutA1: a1Transition("check_out"),
  deleteA1: (fixture) =>
    runGuardedMove(() => deleteAttendee(fixture.a1.attendeeId)),
  editA1Date: (fixture) => runEditA1(fixture, { date: SUN }),
  editA1QtyUp: (fixture) => runEditA1(fixture, { quantity: 2 }),
  editDuration2: async (fixture) => {
    const slug = "guard-tent";
    const verdict = await listingRecord.update(fixture.listingId, {
      ...testListingInput({
        bookableDays: [...VALID_DAY_NAMES],
        customisableDays: false,
        durationDays: 2,
        listingType: "daily",
        maxAttendees: 10,
        name: "Guard Tent",
      }),
      groupIds: [],
      slug,
      slugIndex: await hmacHash(slug),
    });
    return verdict.kind === "written"
      ? okResult(verdict.row)
      : errorResult("refused");
  },
  mergeA1IntoA2: runMergeA1IntoA2,
  reserveA1: async (fixture) => {
    const res = requireSuccess(
      await allocateStockToBooking({
        listingAttendeeId: fixture.a1.bookingId,
        quantity: 1,
        status: "reserved",
        stockItemId: fixture.unitId,
      }),
    );
    fixture.setA1AllocId(res.allocation.id);
    return okResult(res);
  },
  returnA1: a1Transition("return"),
  staleDateEdit: (fixture) => runStaleEdit(fixture, { date: SUN }),
  staleQtyEdit: (fixture) => runStaleEdit(fixture, { quantity: 1 }),
};

const send = (
  fixture: GuardFixture,
  [action]: GuardCommand,
  revision: RevisionLookup,
): GuardResult => GUARD_HANDLERS[action](fixture, revision);

export const observeBookingGuards = observeLinkTrail<
  GuardFixture,
  GuardCommand,
  Awaited<ReturnType<typeof stored>>["state"],
  number,
  never,
  { readonly action: string }
>({
  fieldsOf: ([action]) => ({ action }),
  prepare,
  send,
  stored,
});
