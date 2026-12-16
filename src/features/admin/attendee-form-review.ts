/** Reviewed-line conflict detection and conflict re-render helpers for the
 *  Attendee Edit tab. Preserves unrelated edits on untouched no-op lines and
 *  pins changed or removed rows against concurrent quantity and date edits. */

import type {
  DesiredListingLine,
  ListingAttendeeRow,
} from "#db/attendee-types.ts";
import type { ExistingLine } from "#db/attendees/atomic-update.ts";
import {
  type BookingSnapshot,
  bookingEditDecision,
  bookingSnapshot,
  type StoredBooking,
} from "#db/attendees/booking-review.ts";
import { bookingSlotKey } from "#db/attendees/booking-slot.ts";
import { dateToStartEnd } from "#db/attendees/capacity/range.ts";
import { t } from "#i18n";
import {
  bookingDurationDays,
  resolveSharedDates,
  type SharedDates,
} from "#routes/admin/attendee-form-dates.ts";
import {
  type AttendeeFormLine,
  desiredLineFor,
  isRetainedLine,
  type ParsedAttendeeForm,
} from "#routes/admin/attendee-form-model.ts";
import { pickContactInfo } from "#shared/contact-info.ts";
import { formatDateRangeLabel } from "#shared/date-labels.ts";

const liveDesiredLine = (
  key: string,
  live: ListingAttendeeRow,
): DesiredListingLine => ({
  date: live.start_at?.slice(0, 10) ?? null,
  durationDays: live.start_at ? bookingDurationDays(live) : 1,
  exists: true,
  key,
  listingId: live.listing_id,
  packageGroupId: live.package_group_id,
  parentListingId: live.parent_listing_id,
  quantity: live.quantity,
});

const nonEmptyLineKeys = (
  lines: readonly AttendeeFormLine[],
): ReadonlySet<string> =>
  new Set(lines.filter((line) => line.key !== "").map((line) => line.key));

/** The controls represent the original shared range, even when rows now differ. */
const editedDates = (
  form: ParsedAttendeeForm,
  original: SharedDates,
): boolean =>
  form.startDate !== original.startDate || form.dayCount !== original.dayCount;

const reviewedDates = (form: ParsedAttendeeForm): SharedDates =>
  resolveSharedDates(
    form.lines.flatMap(({ reviewed }) =>
      reviewed ? [{ end_at: reviewed.endAt, start_at: reviewed.startAt }] : [],
    ),
  );

type ReviewContext = {
  readonly existingByKey: ReadonlyMap<string, StoredBooking>;
  readonly hasReviewed: boolean;
  readonly parsed: ParsedAttendeeForm;
  readonly preserveStoredDates: boolean;
};

type LineClassification =
  | { readonly kind: "conflict" }
  | {
      readonly desired: DesiredListingLine;
      readonly existing?: ExistingLine;
      readonly kind: "keep";
    }
  | { readonly existing: ExistingLine; readonly kind: "remove" }
  | { readonly kind: "skip" };

const proposedValues = (
  wanted: DesiredListingLine | null,
  reviewed: BookingSnapshot,
  preserveStoredDates: boolean,
) => {
  if (wanted === null) return null;
  const dates = preserveStoredDates
    ? reviewed
    : dateToStartEnd(wanted.date, wanted.durationDays);
  return { ...dates, quantity: wanted.quantity };
};

const classifyExistingLine = (
  line: AttendeeFormLine,
  ctx: ReviewContext,
): LineClassification => {
  const live = ctx.existingByKey.get(line.key);
  if (live !== undefined && live.listing_id !== line.listingId) {
    return { kind: "conflict" };
  }
  const current = live === undefined ? null : bookingSnapshot(live);
  const reviewed = line.reviewed ?? current;
  if (reviewed === null) return { kind: "conflict" };
  const wanted = isRetainedLine(line)
    ? desiredLineFor(line, ctx.parsed, ctx.preserveStoredDates)
    : null;
  const decision = bookingEditDecision(
    reviewed,
    current,
    proposedValues(wanted, reviewed, ctx.preserveStoredDates),
  );
  if (decision === "conflict") return { kind: "conflict" };
  // A move leaves the old slot empty. The new slot stays in the unseen rows.
  if (live === undefined) return { kind: "skip" };
  const existing = { booking: live, key: line.key };
  if (wanted === null) return { existing, kind: "remove" };
  return {
    desired: decision === "preserve" ? liveDesiredLine(line.key, live) : wanted,
    existing,
    kind: "keep",
  };
};

const classifyBlankLine = (
  line: AttendeeFormLine,
  ctx: ReviewContext,
): LineClassification => {
  if (!isRetainedLine(line)) return { kind: "skip" };
  const wanted = desiredLineFor(line, ctx.parsed, ctx.preserveStoredDates);
  const { startAt } = dateToStartEnd(wanted.date, wanted.durationDays);
  const slotKey = bookingSlotKey(
    wanted.listingId,
    startAt,
    0,
    line.packageGroupId,
  );
  return ctx.hasReviewed && ctx.existingByKey.has(slotKey)
    ? { kind: "conflict" }
    : { desired: wanted, kind: "keep" };
};

const existingOf = (outcome: LineClassification): ExistingLine[] => {
  if (outcome.kind === "remove") return [outcome.existing];
  if (outcome.kind === "keep" && outcome.existing !== undefined) {
    return [outcome.existing];
  }
  return [];
};

export type ReconciledEditLines =
  | { readonly ok: false }
  | {
      readonly desired: DesiredListingLine[];
      readonly existingLines: ExistingLine[];
      readonly ok: true;
    };

/** Reconcile submitted edit form lines against live DB rows. Untouched no-op
 *  lines preserve concurrent edits. Changed or removed lines fail closed on
 *  stale quantities or dates. */
export const reconcileEditLines = (
  parsed: ParsedAttendeeForm,
  existingByKey: ReadonlyMap<string, StoredBooking>,
  sharedDates: SharedDates,
): ReconciledEditLines => {
  const hasReviewed = parsed.lines.some((line) => Boolean(line.reviewed));
  const preserveStoredDates = hasReviewed
    ? !editedDates(parsed, reviewedDates(parsed))
    : sharedDates.hasMixedTimings && !editedDates(parsed, sharedDates);
  const ctx: ReviewContext = {
    existingByKey,
    hasReviewed,
    parsed,
    preserveStoredDates,
  };
  const outcomes = parsed.lines.map((line) =>
    line.key !== ""
      ? classifyExistingLine(line, ctx)
      : classifyBlankLine(line, ctx),
  );
  if (outcomes.some((outcome) => outcome.kind === "conflict")) {
    return { ok: false };
  }
  const submittedKeys = nonEmptyLineKeys(parsed.lines);
  const unseenLive: ExistingLine[] = [...existingByKey.entries()]
    .filter(([key]) => !submittedKeys.has(key))
    .map(([key, booking]) => ({ booking, key }));
  const desired: DesiredListingLine[] = [
    ...outcomes.flatMap((outcome) =>
      outcome.kind === "keep" ? [outcome.desired] : [],
    ),
    ...(hasReviewed
      ? unseenLive.map(({ booking, key }) => liveDesiredLine(key, booking))
      : []),
  ];
  const existingLines: ExistingLine[] = [
    ...outcomes.flatMap((outcome) => existingOf(outcome)),
    ...unseenLive,
  ];
  return { desired, existingLines, ok: true };
};

const datesChangedError = (live: ListingAttendeeRow): string =>
  t("attendee_form.line_changed_dates", {
    current: live.quantity,
    dates: live.start_at
      ? formatDateRangeLabel(live.start_at, live.end_at)
      : t("stock.allocation.undated"),
  });

const sameListingAndPackage = (
  line: AttendeeFormLine,
  freshLine: AttendeeFormLine,
): boolean =>
  line.listingId === freshLine.listingId &&
  line.packageGroupId === freshLine.packageGroupId;

const isStaleLineKey =
  (freshKeys: ReadonlySet<string>) =>
  (line: AttendeeFormLine): boolean =>
    line.key !== "" && !freshKeys.has(line.key);

const matchSubmittedLine = (
  freshLine: AttendeeFormLine,
  submitted: readonly AttendeeFormLine[],
  freshKeys: ReadonlySet<string>,
): AttendeeFormLine | null => {
  if (freshLine.key !== "") {
    const exact = submitted.find((line) => line.key === freshLine.key);
    if (exact !== undefined) return exact;
  }
  const staleKeyMatch = submitted.find(
    (line) =>
      isStaleLineKey(freshKeys)(line) &&
      sameListingAndPackage(line, freshLine) &&
      (freshLine.key === "" ||
        line.parentListingId === freshLine.parentListingId),
  );
  if (staleKeyMatch !== undefined) return staleKeyMatch;
  return (
    submitted.find(
      (line) =>
        line.key === "" &&
        isRetainedLine(line) &&
        sameListingAndPackage(line, freshLine),
    ) ?? null
  );
};

const withSubmittedQty = (
  freshLine: AttendeeFormLine,
  sub: AttendeeFormLine,
  error: string | null,
): AttendeeFormLine => ({
  ...freshLine,
  error,
  noQuantity: sub.noQuantity,
  quantity: sub.quantity,
});

const matchedLineError = (
  live: StoredBooking,
  reviewed: BookingSnapshot,
): string | null => {
  if (live.id !== reviewed.id) {
    return t("attendee_form.line_replaced", { current: live.quantity });
  }
  if (live.start_at !== reviewed.startAt || live.end_at !== reviewed.endAt) {
    return datesChangedError(live);
  }
  if (live.quantity !== reviewed.quantity) {
    return t("attendee_form.line_changed_quantity", {
      current: live.quantity,
      reviewed: reviewed.quantity,
    });
  }
  return null;
};

const conflictMessage = (
  freshLine: AttendeeFormLine,
  sub: AttendeeFormLine,
): string | null => {
  const live = freshLine.existingBooking;
  if (live === null) {
    return sub.key === "" ? null : t("attendee_form.line_removed_elsewhere");
  }
  if (sub.key !== freshLine.key) return datesChangedError(live);
  return sub.reviewed ? matchedLineError(live, sub.reviewed) : null;
};

const mergeConflictLine = (
  freshLine: AttendeeFormLine,
  sub: AttendeeFormLine | null,
  changedDates: boolean,
): AttendeeFormLine => {
  if (sub === null || sub.reviewed === null) return freshLine;
  const reviewed = sub.reviewed;
  const proposedQty =
    !reviewed || !isRetainedLine(sub) || sub.quantity !== reviewed.quantity;
  if (!proposedQty && !(changedDates && reviewed.startAt !== null))
    return freshLine;
  const error = conflictMessage(freshLine, sub);
  return proposedQty
    ? withSubmittedQty(freshLine, sub, error)
    : { ...freshLine, error };
};

/** Rebuild the Edit form after a concurrent change. Refreshes live hidden
 *  baselines and current values while retaining the operator's proposed edits. */
export const buildConflictEditForm = (
  submitted: ParsedAttendeeForm,
  fresh: ParsedAttendeeForm,
): ParsedAttendeeForm => {
  const freshKeys = nonEmptyLineKeys(fresh.lines);
  const changedDates =
    !submitted.lines.some((line) => line.reviewed === null) &&
    editedDates(submitted, reviewedDates(submitted));
  const dates = changedDates ? submitted : fresh;
  return {
    ...pickContactInfo(submitted),
    dayCount: dates.dayCount,
    lines: fresh.lines.map((line) =>
      mergeConflictLine(
        line,
        matchSubmittedLine(line, submitted.lines, freshKeys),
        changedDates,
      ),
    ),
    returnUrl: submitted.returnUrl,
    startDate: dates.startDate,
    statusId: submitted.statusId,
  };
};
