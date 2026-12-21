/**
 * Listing detail page (attendee list with optional date / check-in filters).
 *
 * The roster and CSV share date selection and the rules for attendee data.
 */

import { decryptAttendees } from "#db/attendees/pii.ts";
import {
  type AttendeeQuestionData,
  answeredQuestionData,
} from "#db/questions/attendee-answers/reads.ts";
import { getQuestionsForListing } from "#db/questions/queries.ts";
import { compact, filter, map, pipe, sort, unique } from "#fp";
import {
  type AttendeeListSetup,
  type DateOption,
  readAttendeeListState,
} from "#shared/attendee-list-controls.ts";
import { formatDateLabel } from "#shared/date-labels.ts";
import { coveredDays } from "#shared/dates.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import type { DateString } from "#shared/validation/date-string.ts";
import type { Attendee, ListingWithCount } from "#types";

/** Keep the attendees a chosen day belongs to. A booking counts for every day
 * it covers, so day 2 of a three-day stay lists that stay. The caller's
 * boundary brands the picked day. */
export const filterByDate = (
  attendees: Attendee[],
  date: DateString | null,
): Attendee[] =>
  date
    ? filter((a: Attendee) => coveredDays(a.date, a.end_date).includes(date))(
        attendees,
      )
    : attendees;

const getUniqueDates: (attendees: Attendee[]) => DateOption[] = pipe(
  (attendees: Attendee[]) =>
    attendees.flatMap((a: Attendee) => coveredDays(a.date, a.end_date)),
  (dates) => compact(dates),
  (dates) => unique(dates),
  sort((a, b) => a.localeCompare(b)),
  map((d: DateString) => ({ label: formatDateLabel(d), value: d })),
);

/** The roster's date-picker options. Empty for a listing not booked by the day. */
export const dateOptionsFor = (
  listing: ListingWithCount,
  attendees: Attendee[],
): DateOption[] =>
  listing.listingType === "daily" ? getUniqueDates(attendees) : [];

/** The roster's controls: the day filter for a daily listing, the check-in
 *  filter, sort, and its CSV download. The sort is the table's own
 *  date-and-name order unless the address says otherwise. No listing
 *  dropdown, types, or paging. */
export const rosterListSetup = (
  listing: { id: number; listingType: string },
  dates: DateOption[],
): AttendeeListSetup<null> => ({
  basePath: `/admin/listing/${listing.id}/attendees`,
  csvPath: `/admin/listing/${listing.id}/export`,
  dates,
  defaultSort: null,
  groups: [],
  listings: [],
  withCheckin: true,
  withDates: listing.listingType === "daily",
  withPaging: false,
  withTypes: false,
});

/** The page and its CSV accept the same dates and check-in filters. */
export const rosterSelection = (
  listing: ListingWithCount,
  query: URLSearchParams,
) => {
  const controls = rosterListSetup(listing, []);
  return { controls, state: readAttendeeListState(controls, query) };
};

/** Booked dates are plaintext. Only open the selected people's details. */
export const openRosterDay = (
  raw: Attendee[],
  date: DateString | null,
  key: CryptoKey,
) => decryptAttendees(filterByDate(raw, date), key);

/**
 * Load the questions for a listing together with each attendee's answers
 * (including decrypted free text), shaped for the attendee table / CSV export.
 * Returns undefined when the listing has no questions, so callers can skip the
 * answers UI without an extra check.
 */
export const loadListingQuestionData = async (
  listingId: number,
  attendeeIds: number[],
): Promise<AttendeeQuestionData | undefined> => {
  const questions = await getQuestionsForListing(listingId);
  if (questions.length === 0) return;
  return answeredQuestionData(
    { questions },
    [listingId],
    attendeeIds,
    await requireRequestPrivateKey(),
  );
};
