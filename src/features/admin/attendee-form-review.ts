/** Reviewed-line conflict detection and conflict re-render helpers for the
 *  Attendee Edit tab. Preserves unrelated edits on untouched no-op lines and
 *  pins changed or removed rows against concurrent quantity and date edits. */

import type {
  DesiredListingLine,
  ListingAttendeeRow,
} from "#db/attendee-types.ts";
import type { ExistingLine } from "#db/attendees/atomic-update.ts";
import { bookingSlotKey } from "#db/attendees/booking-slot.ts";
import { dateToStartEnd } from "#db/attendees/capacity/range.ts";
import { t } from "#i18n";
import { bookingDurationDays } from "#routes/admin/attendee-form-dates.ts";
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

const reviewedSnapshot = (line: AttendeeFormLine, live: ListingAttendeeRow) =>
  line.reviewed ?? { endAt: live.end_at, quantity: live.quantity };

type ReviewContext = {
  readonly existingByKey: ReadonlyMap<string, ListingAttendeeRow>;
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

const classifyExistingLine = (
  line: AttendeeFormLine,
  ctx: ReviewContext,
): LineClassification => {
  const live = ctx.existingByKey.get(line.key);
  if (live === undefined || live.listing_id !== line.listingId) {
    return { kind: "conflict" };
  }
  const reviewed = reviewedSnapshot(line, live);
  const drifted =
    live.quantity !== reviewed.quantity || live.end_at !== reviewed.endAt;
  const pinned: ExistingLine = {
    booking: { ...live, end_at: reviewed.endAt, quantity: reviewed.quantity },
    key: line.key,
  };
  if (!isRetainedLine(line)) {
    return drifted
      ? { kind: "conflict" }
      : { existing: pinned, kind: "remove" };
  }
  const wanted = desiredLineFor(line, ctx.parsed, ctx.preserveStoredDates);
  const range = dateToStartEnd(wanted.date, wanted.durationDays);
  const unchangedFromReview =
    live.start_at === range.startAt &&
    reviewed.endAt === range.endAt &&
    reviewed.quantity === wanted.quantity;
  if (unchangedFromReview) {
    return {
      desired: liveDesiredLine(line.key, live),
      existing: { booking: live, key: line.key },
      kind: "keep",
    };
  }
  return drifted
    ? { kind: "conflict" }
    : { desired: wanted, existing: pinned, kind: "keep" };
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
  existingByKey: ReadonlyMap<string, ListingAttendeeRow>,
  preserveStoredDates: boolean,
): ReconciledEditLines => {
  const hasReviewed = parsed.lines.some((line) => Boolean(line.reviewed));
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
  live: ListingAttendeeRow,
  reviewedQty: number,
  reviewedEndAt: string | null,
): string | null => {
  if (live.end_at !== reviewedEndAt) return datesChangedError(live);
  if (live.quantity !== reviewedQty) {
    return t("attendee_form.line_changed_quantity", {
      current: live.quantity,
      reviewed: reviewedQty,
    });
  }
  return null;
};

const mergeMatchedLine = (
  freshLine: AttendeeFormLine,
  live: ListingAttendeeRow,
  sub: AttendeeFormLine,
): AttendeeFormLine => {
  const reviewed = reviewedSnapshot(sub, live);
  const proposedChanged =
    !isRetainedLine(sub) ||
    sub.quantity !== reviewed.quantity ||
    sub.noQuantity !== (reviewed.quantity === 0);
  if (!proposedChanged) return freshLine;
  return withSubmittedQty(
    freshLine,
    sub,
    matchedLineError(live, reviewed.quantity, reviewed.endAt),
  );
};

const mergeConflictLine = (
  freshLine: AttendeeFormLine,
  sub: AttendeeFormLine | null,
): AttendeeFormLine => {
  if (sub === null) return freshLine;
  const live = freshLine.existingBooking;
  if (live !== null && sub.key === freshLine.key) {
    return mergeMatchedLine(freshLine, live, sub);
  }
  const error =
    live !== null
      ? datesChangedError(live)
      : sub.key !== ""
        ? t("attendee_form.line_removed_elsewhere")
        : null;
  return withSubmittedQty(freshLine, sub, error);
};

/** Rebuild the Edit form after a concurrent change. Refreshes live hidden
 *  baselines and current values while retaining the operator's proposed edits. */
export const buildConflictEditForm = (
  submitted: ParsedAttendeeForm,
  fresh: ParsedAttendeeForm,
): ParsedAttendeeForm => {
  const freshKeys = nonEmptyLineKeys(fresh.lines);
  const datesShifted = submitted.lines.some(isStaleLineKey(freshKeys));
  return {
    ...pickContactInfo(submitted),
    dayCount: datesShifted ? fresh.dayCount : submitted.dayCount,
    lines: fresh.lines.map((line) =>
      mergeConflictLine(
        line,
        matchSubmittedLine(line, submitted.lines, freshKeys),
      ),
    ),
    returnUrl: submitted.returnUrl,
    startDate: datesShifted ? fresh.startDate : submitted.startDate,
    statusId: submitted.statusId,
  };
};
