/**
 * Warnings the manual attendee form shows beside booked lines: over-duration
 * and overbooking. Both are allowed for admin saves, so they surface as
 * warnings, not errors. A parent booked without a child is a fact about the
 * saved booking, so the attendee page warns about it on every tab.
 */

import { linesCapacityPart } from "#db/attendees/capacity/checks.ts";
import { projectPart } from "#db/fill-together.ts";
import {
  type BookedFormLine,
  isBookedLine,
  type ParsedAttendeeForm,
} from "#features/admin/attendee-form-model.ts";
import { compact, mapNotNullish, sumOf } from "#fp";
import { t } from "#i18n";
import { requireValue } from "#shared/required-value.ts";
import { isIsoDate } from "#shared/validation/date-string.ts";

/** A booked daily listing booked for longer than its own duration allows —
 * permitted (every daily listing shares one range), so a warning not an error. */
const overDurationWarning = (
  line: BookedFormLine,
  dayCount: number,
): string | null => {
  const { listing } = line;
  if (listing.listingType !== "daily" || dayCount <= listing.durationDays) {
    return null;
  }
  return t("attendee_form.warn_over_duration", {
    count: dayCount,
    max: listing.durationDays,
    title: listing.name,
  });
};

const firstLine = (lines: readonly BookedFormLine[]): BookedFormLine =>
  requireValue(lines[0], "Grouped booking lines are non-empty");

const bookingRangeFor = (
  line: BookedFormLine,
  dailyRange: { date: string; durationDays: number } | null,
) =>
  line.listing.listingType !== "daily"
    ? { date: null, durationDays: 1 }
    : dailyRange;

type GroupedListingDemand = {
  readonly first: BookedFormLine;
  readonly listingId: number;
  readonly quantity: number;
};

/** The set of booked listing ids that overbook capacity. The check is one
 * batched self-excluding pass (the same one the save uses) over each
 * listing's summed lines. A daily listing with no valid shared date is
 * skipped — the date error already blocks saving. */
const checkableDemand = (
  groups: readonly GroupedListingDemand[],
  parsed: ParsedAttendeeForm,
) => {
  const dailyRange =
    isIsoDate(parsed.startDate) && parsed.dayCount !== null
      ? { date: parsed.startDate, durationDays: parsed.dayCount }
      : null;
  return mapNotNullish(
    ({ first, listingId, quantity }: GroupedListingDemand) => {
      const range = bookingRangeFor(first, dailyRange);
      return range ? { ...range, listingId, quantity } : null;
    },
  )(groups);
};

/** Overbooking message for one listing's summed booked lines. */
const overbookMessage = (line: BookedFormLine, quantity: number): string =>
  t("attendee_form.warn_overbooked", {
    quantity,
    title: line.listing.name,
  });

/**
 * Over-duration + overbooking warnings for every booked line, keyed by
 * listing id plus a flat list for the top-of-form summary. The capacity side
 * is one batched query for the whole form, not one per line.
 */
export const bookingWarningsPart = (
  parsed: ParsedAttendeeForm,
  excludeAttendeeId: number | undefined,
) => {
  const booked = parsed.lines.filter(isBookedLine);
  const groups: GroupedListingDemand[] = [
    ...Map.groupBy(booked, ({ listingId }) => listingId),
  ].map(([listingId, lines]) => ({
    first: firstLine(lines),
    listingId,
    quantity: sumOf((line: BookedFormLine) => line.quantity)(lines),
  }));
  const demand = checkableDemand(groups, parsed);
  return projectPart(linesCapacityPart(demand, excludeAttendeeId), (fits) => {
    const overbooked = new Set(
      demand.flatMap(({ listingId }, i) => (fits[i] ? [] : [listingId])),
    );
    return warningsFor(groups, parsed, overbooked);
  });
};

const warningsFor = (
  groups: GroupedListingDemand[],
  parsed: ParsedAttendeeForm,
  overbooked: Set<number>,
) => {
  // One warning set per LISTING (its lines share capacity and the date range).
  // It attaches to the listing's first booked line and shows on each of its rows.
  const entries = mapNotNullish(
    ({
      first,
      listingId,
      quantity,
    }: GroupedListingDemand): [number, string[]] | null => {
      const warns = compact([
        parsed.dayCount === null
          ? null
          : overDurationWarning(first, parsed.dayCount),
        overbooked.has(listingId) ? overbookMessage(first, quantity) : null,
      ]);
      return warns.length > 0 ? [listingId, warns] : null;
    },
  )(groups);
  return {
    byListing: new Map(entries),
    top: entries.flatMap(([, warns]) => warns),
  };
};
