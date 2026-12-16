/**
 * Isolated production-DB observer for `verification/StockBookingGuards.tla`.
 * Exercises real `commitReviewedStockAssignment`, `transitionStockAllocations`,
 * `listingRecord.update`, `applyAttendeeAtomicEdit`, stale `buildAttendeeEditBatch`,
 * `deleteAttendee`, and `applyAttendeeMerge` in sequence and records exact
 * before/after state snapshots.
 */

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
import {
  allocateStockToBooking,
  commitReviewedStockAssignment,
} from "#db/stock/allocations.ts";
import { byId, lazyRef, requiredMapValue } from "#fp";
import {
  bookDailySlot,
  dailyListingInput,
  seedDailyStockRoom,
  transitionOneAllocation,
} from "#scripts/verify-models/stock-booking-setup.ts";
import { keyedWriteOutcome } from "#scripts/verify-models/stock-fixtures.ts";
import { observeLinkTrail } from "#scripts/verify-models/stock-link-model.ts";
import { modelOwnerPrivateKey } from "#scripts/verify-models/subscriptions/environment.ts";
import { addDays } from "#shared/dates.ts";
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
import type { ReviewedAssignCommand } from "#shared/stock/allocation-wire.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";

type GuardAction =
  | "captureStaleA1"
  | "editA1QtyUp"
  | "staleQtyEdit"
  | "staleReviewedAssign"
  | "reviewedAssign"
  | "retryReviewedAssign"
  | "checkoutA1"
  | "returnA1"
  | "cancelA2"
  | "editDuration2"
  | "editA1Date"
  | "staleDateEdit"
  | "staleRemoveLine"
  | "replaceA1Line"
  | "deleteA1"
  | "mergeA1IntoA2";

export type GuardCommand = readonly [GuardAction, number];

const FRI = "2026-06-12";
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

const windowFromRow = (row: {
  readonly end_at: string | null;
  readonly start_at: string | null;
}) => {
  const startDay = parseDateStringOrThrow(
    requireValue(row.start_at, "Expected start_at").slice(0, 10),
    "guard start",
  );
  const days = daySpanOf({ endAt: row.end_at, startAt: row.start_at });
  return { endDay: addDays(startDay, days), startDay };
};

const GUARD_LISTING = {
  customisableDays: false,
  name: "Guard Tent",
  slug: "guard-tent",
} as const;

type StaleSnapshot = {
  readonly days: number;
  readonly qty: number;
  readonly rows: Map<string, LiveBookingRow>;
};

const noValue = (): null => null;

const prepare = async () => {
  const privateKey = await modelOwnerPrivateKey();
  const { listingId, unitId } = await seedDailyStockRoom({
    ...GUARD_LISTING,
    durationDays: 1,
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
  const [getStale, setStale] = lazyRef<StaleSnapshot | null>(noValue);
  const [getLastAssign, setLastAssign] = lazyRef<ReviewedAssignCommand | null>(
    noValue,
  );
  return {
    a1,
    a2,
    a2AllocId: initRes.allocation.id,
    getA1AllocId,
    getLastAssign,
    getStale,
    listingId,
    privateKey: await importPrivateKey(privateKey),
    setA1AllocId,
    setLastAssign,
    setStale,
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
  const [attendees, allBookingRows, allocs, listings] = await readBatchPrimary([
    from(tables.attendees).where({ id: fixture.a1.attendeeId }).pick("id"),
    from(tables.listing_attendees).pick(
      "attendeeId",
      "endAt",
      "id",
      "quantity",
      "startAt",
    ),
    from(tables.stock_allocations).pick(
      "id",
      "listingAttendeeId",
      "revision",
      "status",
    ),
    from(tables.listings).where({ id: fixture.listingId }).pick("durationDays"),
  ]);
  const a1AllocId = fixture.getA1AllocId();
  const a1Row = allBookingRows.find(
    (row) => row.attendeeId === fixture.a1.attendeeId,
  );
  const bookingById = byId(allBookingRows);
  const allocById = byId(allocs);
  const a1Alloc = allocById.get(a1AllocId);
  const a2Alloc = allocById.get(fixture.a2AllocId);
  const ownerAttendeeId =
    a1Alloc === undefined
      ? undefined
      : bookingById.get(a1Alloc.listingAttendeeId)?.attendeeId;
  const allocOwner =
    ownerAttendeeId === undefined
      ? 0
      : ownerAttendeeId === fixture.a1.attendeeId
        ? 1
        : 2;
  const orphanCount = allocs.filter(
    (row) => !bookingById.has(row.listingAttendeeId),
  ).length;
  const listing = requireValue(listings[0], "Missing fixture listing");
  const stale = fixture.getStale();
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
      OrphanAllocs: orphanCount,
      StaleDays: stale?.days ?? 0,
      StaleQty: stale?.qty ?? 0,
    },
  };
};

const blankPii = (name: string) => ({
  address: "",
  email: `${name}@example.test`,
  name,
  phone: "",
  special_instructions: "",
});

const a1Pii = {
  ...blankPii("alice"),
  lat: "",
  lng: "",
  payment_id: "",
  ticket_token: "guard-a1",
};

const transitionOne = async (
  allocId: number,
  event: "cancel" | "check_out" | "return",
  revision: RevisionLookup,
): GuardResult =>
  okResult(
    requireSuccess(
      await transitionOneAllocation(allocId, revision(allocId), event),
    ),
  );

const a1Transition =
  (event: "check_out" | "return") =>
  (fixture: GuardFixture, revision: RevisionLookup): GuardResult =>
    transitionOne(fixture.getA1AllocId(), event, revision);

type LiveBookingRow = ListingAttendeeRow & { readonly id: number };

const liveBookingRows = (attendeeId: number) =>
  queryAllPrimary<LiveBookingRow>(
    sql`SELECT id, ${LISTING_ATTENDEE_ROW_COLS} FROM listing_attendees WHERE attendee_id = ${attendeeId}`,
  );

const rowDays = (row: ListingAttendeeRow): number =>
  daySpanOf({ endAt: row.end_at, startAt: row.start_at });

const desiredFromRow = (
  row: ListingAttendeeRow,
  overrides: Partial<DesiredListingLine>,
): DesiredListingLine => ({
  date: requireValue(row.start_at, "Expected booking start_at").slice(0, 10),
  durationDays: rowDays(row),
  exists: true,
  key: lineKeyFromBooking(row),
  listingId: row.listing_id,
  packageGroupId: row.package_group_id,
  parentListingId: row.parent_listing_id,
  quantity: row.quantity,
  ...overrides,
});

const staleSnapshotOf = (fixture: GuardFixture) => {
  const stale = requireValue(fixture.getStale(), "No stale snapshot");
  return {
    row: requireValue([...stale.rows.values()][0], "Empty stale snapshot"),
    rows: stale.rows,
  };
};

const liveA1Snapshot = async (fixture: GuardFixture) => {
  const rows = await liveBookingRows(fixture.a1.attendeeId);
  return {
    live: requireValue(rows[0], "Missing A1 booking row"),
    rows,
  };
};

const editLiveA1 = async (
  fixture: GuardFixture,
  desiredFor: (live: LiveBookingRow) => DesiredListingLine[],
): GuardResult => {
  const { live } = await liveA1Snapshot(fixture);
  const res = await applyAttendeeAtomicEdit(
    fixture.a1.attendeeId,
    a1Pii,
    desiredFor(live),
    { allowOverbook: true },
  );
  return res.success ? okResult(res) : errorResult(res.reason);
};

const replacementLine = (
  fixture: GuardFixture,
  row: ListingAttendeeRow,
): DesiredListingLine => ({
  date: FRI,
  durationDays: rowDays(row),
  exists: false,
  key: "",
  listingId: fixture.listingId,
  packageGroupId: 0,
  parentListingId: 0,
  quantity: row.quantity,
});

const runGuardedMove = async (
  run: () => Promise<unknown>,
  fixedError?: string,
): GuardResult => {
  try {
    await run();
    return okResult(undefined);
  } catch (error) {
    return errorResult(
      fixedError ?? requireValue(String(error).split(":")[0], "Error label"),
    );
  }
};

const runStaleBatch = (
  fixture: GuardFixture,
  desiredFor: (staleRow: ListingAttendeeRow) => DesiredListingLine[],
): GuardResult => {
  const { row, rows } = staleSnapshotOf(fixture);
  const stmts = buildAttendeeEditBatch(
    fixture.a1.attendeeId,
    desiredFor(row),
    rows,
    { allowOverbook: true, removedLineAnswers: "refuse" },
  );
  return runGuardedMove(
    () => withTransaction((tx) => tx.batch(stmts)),
    "stale",
  );
};

const runStaleEdit: EditRunner = (fixture, overrides) =>
  runStaleBatch(fixture, (staleRow) => [desiredFromRow(staleRow, overrides)]);

const runEditA1: EditRunner = (fixture, overrides) =>
  editLiveA1(fixture, (live) => [desiredFromRow(live, overrides)]);

const reviewedCommandFor = (
  fixture: GuardFixture,
  row: LiveBookingRow,
  key: string,
): ReviewedAssignCommand => ({
  attendeeId: fixture.a1.attendeeId,
  expectedDates: windowFromRow(row),
  expectedOrderQuantity: row.quantity,
  idempotencyKey: key,
  includeKit: false,
  kind: "assign",
  listingAttendeeId: row.id,
  quantity: 1,
  status: "reserved",
  stockItemId: fixture.unitId,
});

const runMergeA1IntoA2 = async (fixture: GuardFixture): GuardResult => {
  const [sourceBookings, targetBookings] = await Promise.all([
    liveBookingRows(fixture.a1.attendeeId),
    liveBookingRows(fixture.a2.attendeeId),
  ]);
  const diff = await buildAttendeeMergeDiff(
    {
      sourceBookings,
      sourceId: fixture.a1.attendeeId,
      sourcePii: a1Pii,
      targetBookings,
      targetId: fixture.a2.attendeeId,
      targetPii: blankPii("bob"),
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
    (
      fixture: GuardFixture,
      revision: RevisionLookup,
      seq: number,
    ) => GuardResult
  >
> = {
  cancelA2: (fixture, revision) =>
    transitionOne(fixture.a2AllocId, "cancel", revision),
  captureStaleA1: async (fixture) => {
    const { live, rows } = await liveA1Snapshot(fixture);
    fixture.setStale({
      days: rowDays(live),
      qty: live.quantity,
      rows: new Map(rows.map((row) => [lineKeyFromBooking(row), row])),
    });
    return okResult(undefined);
  },
  checkoutA1: a1Transition("check_out"),
  deleteA1: (fixture) =>
    runGuardedMove(() => deleteAttendee(fixture.a1.attendeeId)),
  editA1Date: (fixture) => runEditA1(fixture, { date: SUN }),
  editA1QtyUp: (fixture) => runEditA1(fixture, { quantity: 2 }),
  editDuration2: async (fixture) => {
    const verdict = await listingRecord.update(fixture.listingId, {
      ...(await dailyListingInput({ ...GUARD_LISTING, durationDays: 2 })),
      groupIds: [],
    });
    return verdict.kind === "written"
      ? okResult(verdict.row)
      : errorResult("refused");
  },
  mergeA1IntoA2: runMergeA1IntoA2,
  replaceA1Line: (fixture) =>
    editLiveA1(fixture, (live) => [replacementLine(fixture, live)]),
  retryReviewedAssign: async (fixture) =>
    keyedWriteOutcome(
      await commitReviewedStockAssignment(
        requireValue(fixture.getLastAssign(), "No prior assign"),
      ),
    ),
  returnA1: a1Transition("return"),
  reviewedAssign: async (fixture, _revision, seq) => {
    const { live } = await liveA1Snapshot(fixture);
    const cmd = reviewedCommandFor(fixture, live, `guard-assign-${seq}`);
    fixture.setLastAssign(cmd);
    const res = requireSuccess(await commitReviewedStockAssignment(cmd));
    fixture.setA1AllocId(res.allocation.id);
    return okResult(res);
  },
  staleDateEdit: (fixture) => runStaleEdit(fixture, { date: SUN }),
  staleQtyEdit: (fixture) =>
    runStaleBatch(fixture, (staleRow) => [
      desiredFromRow(staleRow, { quantity: staleRow.quantity === 1 ? 2 : 1 }),
    ]),
  staleRemoveLine: (fixture) =>
    runStaleBatch(fixture, (staleRow) => [replacementLine(fixture, staleRow)]),
  staleReviewedAssign: async (fixture, _revision, seq) => {
    const { row } = staleSnapshotOf(fixture);
    return keyedWriteOutcome(
      await commitReviewedStockAssignment(
        reviewedCommandFor(fixture, row, `guard-stale-assign-${seq}`),
      ),
    );
  },
};

const send = (
  fixture: GuardFixture,
  [action, seq]: GuardCommand,
  { revision }: { readonly revision: RevisionLookup },
): GuardResult => GUARD_HANDLERS[action](fixture, revision, seq);

export const observeBookingGuards = observeLinkTrail({
  fieldsOf: ([action]: GuardCommand) => ({ action }),
  prepare,
  send,
  stored,
});
