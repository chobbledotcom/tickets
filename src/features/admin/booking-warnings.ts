/**
 * Warnings the manual attendee form shows beside booked lines: over-duration
 * and overbooking. Both are allowed for admin saves, so they surface as
 * warnings, not errors. A parent booked without a child is a fact about the
 * saved booking, so the attendee page warns about it on every tab.
 */

import { checkLinesCapacity } from "#db/attendees/capacity/checks.ts";
import { compact, mapNotNullish, sumOf } from "#fp";
import { t } from "#i18n";
import {
  type BookedFormLine,
  isBookedLine,
  type ParsedAttendeeForm,
} from "#routes/admin/attendee-form-model.ts";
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

/** The capacity-check booking shape for one listing's TOTAL booked quantity
 * on the shared range (daily) or no date (standard). A listing booked through
 * two paths demands the SUM of its lines, so the overbook warning judges the
 * whole demand, not each path alone. */
const listingBookingFor = (
  line: BookedFormLine,
  quantity: number,
  parsed: ParsedAttendeeForm,
) => {
  const isDaily = line.listing.listingType === "daily";
  return {
    date: isDaily ? parsed.startDate : null,
    durationDays: isDaily ? parsed.dayCount : 1,
    listingId: line.listingId,
    quantity,
  };
};

const firstLine = (lines: readonly BookedFormLine[]): BookedFormLine =>
  requireValue(lines[0], "Grouped booking lines are non-empty");

/** The set of booked listing ids that overbook capacity. The check is one
 * batched self-excluding pass (the same one the save uses) over each
 * listing's summed lines. A daily listing with no valid shared date is
 * skipped — the date error already blocks saving. */
const overbookedListingIds = async (
  booked: BookedFormLine[],
  parsed: ParsedAttendeeForm,
  excludeAttendeeId: number | undefined,
): Promise<Set<number>> => {
  const grouped = [
    ...Map.groupBy(
      booked.filter(
        (line) =>
          line.listing.listingType !== "daily" || isIsoDate(parsed.startDate),
      ),
      ({ listingId }) => listingId,
    ).values(),
  ].map((lines) => ({
    first: firstLine(lines),
    quantity: sumOf((line: BookedFormLine) => line.quantity)(lines),
  }));
  const fits = await checkLinesCapacity(
    grouped.map(({ first, quantity }) =>
      listingBookingFor(first, quantity, parsed),
    ),
    excludeAttendeeId,
  );
  return new Set(
    grouped.flatMap(({ first }, i) => (fits[i] ? [] : [first.listingId])),
  );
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
export const computeWarnings = async (
  parsed: ParsedAttendeeForm,
  excludeAttendeeId: number | undefined,
): Promise<{ byListing: Map<number, string[]>; top: string[] }> => {
  const booked = parsed.lines.filter(isBookedLine);
  const overbooked = await overbookedListingIds(
    booked,
    parsed,
    excludeAttendeeId,
  );
  // One warning set per LISTING (its lines share capacity and the date range).
  // It attaches to the listing's first booked line and shows on each of its rows.
  const entries = mapNotNullish(
    ([listingId, lines]: [number, BookedFormLine[]]):
      | [number, string[]]
      | null => {
      const first = firstLine(lines);
      const total = sumOf((line: BookedFormLine) => line.quantity)(lines);
      const warns = compact([
        overDurationWarning(first, parsed.dayCount),
        overbooked.has(listingId) ? overbookMessage(first, total) : null,
      ]);
      return warns.length > 0 ? [listingId, warns] : null;
    },
  )(Map.groupBy(booked, ({ listingId }) => listingId));
  return {
    byListing: new Map(entries),
    top: entries.flatMap(([, warns]) => warns),
  };
};
