/**
 * Isolated production-DB observer for `verification/StockBookingGuards.tla`.
 * Exercises real `commitReviewedStockAssignment`, `transitionStockAllocations`,
 * `listingRecord.update`, `applyAttendeeAtomicEdit`, stale `buildAttendeeEditBatch`,
 * `deleteAttendee`, and `applyAttendeeMerge` in sequence and records exact
 * before/after state snapshots.
 */

import { importPrivateKey } from "#crypto/hybrid.ts";
import {
  enabledFeaturesSettingQuery,
  isWarehouseEnabledFromRows,
  setAdminFeatureEnabled,
} from "#db/admin-features.ts";
import type {
  AttendeePii,
  DesiredListingLine,
  ListingAttendeeRow,
} from "#db/attendee-types.ts";
import {
  applyAttendeeAtomicEdit,
  buildAttendeeEditBatch,
  existingByKeyMap,
  lineKeyFromBooking,
  loadExistingLines,
} from "#db/attendees/atomic-update.ts";
import {
  bookingSnapshot,
  type StoredBooking,
} from "#db/attendees/booking-review.ts";
import { deleteAttendee } from "#db/attendees/delete.ts";
import { withTransaction } from "#db/client.ts";
import { getListingWithCount } from "#db/listings/records.ts";
import { readBatchPrimary } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import {
  allocateStockToBooking,
  commitReviewedStockAssignment,
} from "#db/stock/allocations/writes.ts";
import { byId, lazyRef, requiredMapValue } from "#fp";
import { resolveSharedDates } from "#routes/admin/attendee-form-dates.ts";
import { reconcileEditLines } from "#routes/admin/attendee-form-review.ts";
import {
  daySpanOf,
  desiredFromRow,
  pinnedRowOf,
  reviewedEditForm,
  reviewFields,
  runGuardedMove,
  type StaleSnapshot,
  validationReview,
  windowFromRow,
} from "#scripts/verify-models/stock/booking-edits.ts";
import {
  blankAttendeePii,
  bookDailySlot,
  dailyListingInput,
  liveBookingRows,
  mergeAttendeesKeepingTarget,
  seedDailyStockRoom,
  transitionOneAllocation,
} from "#scripts/verify-models/stock/booking-setup.ts";
import { keyedWriteOutcome } from "#scripts/verify-models/stock/fixtures.ts";
import { observeLinkTrail } from "#scripts/verify-models/stock/link-model.ts";
import { modelOwnerPrivateKey } from "#scripts/verify-models/subscriptions/environment.ts";
import { listingRecord } from "#shared/records/listings.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  errorResult,
  okResult,
  type Result,
  requireSuccess,
} from "#shared/result.ts";
import type { ReviewedAssignCommand } from "#shared/stock/allocations/wire.ts";

/* jscpd:ignore-start -- static data, not code */
type GuardAction =
  | "captureStaleA1"
  | "editA1QtyUp"
  | "validationError"
  | "correctName"
  | "replaceSameSlot"
  | "reviewReplacement"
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
  | "mergeA1IntoA2"
  | "disableWarehouse"
  | "enableWarehouse";
/* jscpd:ignore-end */

export type GuardCommand = readonly [GuardAction, number];

const FRI = "2026-06-12";
const SAT = "2026-06-13";
const SUN = "2026-06-14";

const GUARD_LISTING = {
  customisableDays: false,
  name: "Guard Tent",
  slug: "guard-tent",
} as const;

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
  const [attendees, allBookingRows, allocs, listings, featureRows] =
    await readBatchPrimary([
      from(tables.attendees).where({ id: fixture.a1.attendeeId }).pick("id"),
      from(tables.listing_attendees).pick(
        "attendeeId",
        "endAt",
        "id",
        "listingId",
        "packageGroupId",
        "parentListingId",
        "quantity",
        "startAt",
      ),
      from(tables.stock_allocations).pick(
        "id",
        "listingAttendeeId",
        "revision",
        "status",
      ),
      from(tables.listings)
        .where({ id: fixture.listingId })
        .pick("durationDays"),
      enabledFeaturesSettingQuery(),
    ]);
  const a1Row = allBookingRows.find(
    (row) => row.attendeeId === fixture.a1.attendeeId,
  );
  const bookingById = byId(allBookingRows);
  const allocById = byId(allocs);
  const a1Alloc = allocById.get(fixture.getA1AllocId());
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
      Duration: requireValue(listings[0], "Missing fixture listing")
        .durationDays,
      OrphanAllocs: allocs.filter((r) => !bookingById.has(r.listingAttendeeId))
        .length,
      ...reviewFields(stale, a1Row),
      WarehouseOn: isWarehouseEnabledFromRows(featureRows),
    },
  };
};

const a1Pii = {
  ...blankAttendeePii("alice"),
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

const staleSnapshotOf = (fixture: GuardFixture) =>
  requireValue(fixture.getStale(), "No stale snapshot");

const liveA1Snapshot = async (fixture: GuardFixture) => {
  const [row] = await liveBookingRows(fixture.a1.attendeeId);
  return requireValue(row, "Missing A1 booking row");
};

const commitAtomicEdit = async (
  fixture: GuardFixture,
  pii: AttendeePii,
  desired: DesiredListingLine[],
  existingByKey: ReadonlyMap<string, StoredBooking>,
): GuardResult => {
  const res = await applyAttendeeAtomicEdit(
    fixture.a1.attendeeId,
    pii,
    desired,
    {
      allowOverbook: true,
      existingByKey,
    },
  );
  return res.success ? okResult(res) : errorResult(res.reason);
};

const loadA1Edit = async (fixture: GuardFixture) => {
  const existing = await loadExistingLines(fixture.a1.attendeeId);
  return {
    existingByKey: existingByKeyMap(existing),
    live: requireValue(existing[0], "Missing A1 booking row").booking,
  };
};

const editLiveA1 = async (
  fixture: GuardFixture,
  desiredFor: (live: StoredBooking) => DesiredListingLine[],
): GuardResult => {
  const { live, existingByKey } = await loadA1Edit(fixture);
  return commitAtomicEdit(fixture, a1Pii, desiredFor(live), existingByKey);
};

const runReconciled = async (
  fixture: GuardFixture,
  quantity: number,
  commit: boolean,
): GuardResult => {
  const stale = staleSnapshotOf(fixture);
  const listing = requireValue(
    await getListingWithCount(fixture.listingId),
    "Missing guard listing",
  );
  const { live, existingByKey } = await loadA1Edit(fixture);
  const reconciled = reconcileEditLines(
    reviewedEditForm(stale, listing, live, quantity),
    existingByKey,
    resolveSharedDates(
      [...existingByKey.values()],
      new Map([[listing.id, listing.listingType]]),
    ),
  );
  if (!reconciled.ok) return errorResult("conflict");
  if (!commit) return errorResult("apply");
  return commitAtomicEdit(
    fixture,
    { ...a1Pii, name: "Alice Corrected" },
    reconciled.desired,
    existingByKey,
  );
};

const replacementLine = (
  row: ListingAttendeeRow,
  date?: string,
): DesiredListingLine =>
  desiredFromRow(row, {
    ...(date === undefined ? {} : { date }),
    exists: false,
    key: "",
  });

const replaceA1Line = (fixture: GuardFixture) =>
  editLiveA1(fixture, (live) => [replacementLine(live, FRI)]);

const replaceSameSlot = (fixture: GuardFixture) =>
  editLiveA1(fixture, (live) => [replacementLine(live)]);

const runStaleBatch = (
  fixture: GuardFixture,
  desiredFor: (staleRow: ListingAttendeeRow) => DesiredListingLine[],
): GuardResult => {
  const row = pinnedRowOf(staleSnapshotOf(fixture));
  const stmts = buildAttendeeEditBatch(
    fixture.a1.attendeeId,
    desiredFor(row),
    new Map([[lineKeyFromBooking(row), row]]),
    { allowOverbook: true, removedLineAnswers: "refuse" },
  );
  return runGuardedMove(() => withTransaction((tx) => tx.batch(stmts)), true);
};

const runStaleEdit: EditRunner = (fixture, overrides) =>
  runStaleBatch(fixture, (staleRow) => [desiredFromRow(staleRow, overrides)]);

const runEditA1: EditRunner = (fixture, overrides) =>
  editLiveA1(fixture, (live) => [desiredFromRow(live, overrides)]);

const reviewedCommandFor = (
  fixture: GuardFixture,
  row: StoredBooking,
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

const runMergeA1IntoA2 = (fixture: GuardFixture): GuardResult =>
  runGuardedMove(() =>
    mergeAttendeesKeepingTarget({
      privateKey: fixture.privateKey,
      sourceId: fixture.a1.attendeeId,
      sourcePii: a1Pii,
      targetId: fixture.a2.attendeeId,
      targetPii: blankAttendeePii("bob"),
    }),
  );

const GUARD_HANDLERS: Readonly<
  Record<
    GuardAction,
    (
      fixture: GuardFixture,
      revision: RevisionLookup,
      seq: number,
      fault?: "advanceReview",
    ) => GuardResult
  >
> = {
  cancelA2: (fixture, revision) =>
    transitionOne(fixture.a2AllocId, "cancel", revision),
  captureStaleA1: async (fixture) => {
    const row = await liveA1Snapshot(fixture);
    fixture.setStale({ review: bookingSnapshot(row), row });
    return okResult(undefined);
  },
  checkoutA1: a1Transition("check_out"),
  correctName: (fixture) =>
    runReconciled(fixture, staleSnapshotOf(fixture).row.quantity, true),
  deleteA1: (fixture) =>
    runGuardedMove(() => deleteAttendee(fixture.a1.attendeeId)),
  disableWarehouse: async () =>
    (await setAdminFeatureEnabled("warehouse", false))
      ? okResult(undefined)
      : errorResult("refused"),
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
  enableWarehouse: async () => {
    await setAdminFeatureEnabled("warehouse", true);
    return okResult(undefined);
  },
  mergeA1IntoA2: runMergeA1IntoA2,
  replaceA1Line,
  replaceSameSlot,
  retryReviewedAssign: async (fixture) =>
    keyedWriteOutcome(
      await commitReviewedStockAssignment(
        requireValue(fixture.getLastAssign(), "No prior assign"),
      ),
    ),
  returnA1: a1Transition("return"),
  reviewedAssign: async (fixture, _revision, seq) => {
    const live = await liveA1Snapshot(fixture);
    const cmd = reviewedCommandFor(fixture, live, `guard-assign-${seq}`);
    const res = await commitReviewedStockAssignment(cmd);
    if (!res.ok) return errorResult(res.error.code);
    fixture.setLastAssign(cmd);
    fixture.setA1AllocId(res.value.allocation.id);
    return okResult(res.value);
  },
  reviewReplacement: (fixture) => runReconciled(fixture, 1, false),
  staleDateEdit: (fixture) => runStaleEdit(fixture, { date: SUN }),
  staleQtyEdit: (fixture) =>
    runStaleBatch(fixture, (staleRow) => [
      desiredFromRow(staleRow, { quantity: staleRow.quantity === 1 ? 2 : 1 }),
    ]),
  staleRemoveLine: (fixture) =>
    runStaleBatch(fixture, (staleRow) => [replacementLine(staleRow, FRI)]),
  staleReviewedAssign: async (fixture, _revision, seq) => {
    const row = pinnedRowOf(staleSnapshotOf(fixture));
    return keyedWriteOutcome(
      await commitReviewedStockAssignment(
        reviewedCommandFor(fixture, row, `guard-stale-assign-${seq}`),
      ),
    );
  },
  validationError: async (fixture, _revision, _seq, fault) => {
    const live = await liveA1Snapshot(fixture);
    fixture.setStale(
      validationReview(
        staleSnapshotOf(fixture),
        live,
        fault === "advanceReview",
      ),
    );
    return okResult(undefined);
  },
};

const send = (
  fixture: GuardFixture,
  [action, seq]: GuardCommand,
  { revision }: { readonly revision: RevisionLookup },
  fault?: "advanceReview",
): GuardResult => GUARD_HANDLERS[action](fixture, revision, seq, fault);

export const observeBookingGuards = observeLinkTrail({
  fieldsOf: ([action]: GuardCommand) => ({ action }),
  prepare,
  send,
  stored,
});
