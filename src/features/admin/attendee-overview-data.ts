/** The customer record supplies the ids for the banner and the active tab. */

import {
  attendeeActivityLogStatement,
  decryptLogRows,
} from "#db/activity-log.ts";
import {
  attendeeStatuses,
  attendeeStatusesStatement,
} from "#db/attendee-statuses.ts";
import {
  attendeeCorePart,
  attendeeParentChildrenStatement,
  bookedListingNames,
} from "#db/attendees/page-read.ts";
import { assignedSiteListingsPart } from "#db/built-sites/claims.ts";
import { contactPreferencesStatement } from "#db/contact-preferences.ts";
import {
  combinePageParts,
  fillRows,
  pageRows,
  projectPageRows,
  readPage,
} from "#db/fill-together.ts";
import {
  bookedAnswersStatement,
  comparedLineAnswersStatement,
  openBookedAnswers,
  openBookedLineAnswers,
} from "#db/questions/attendee-answers/at-booking.ts";
import { lineSlotOfRow } from "#db/questions/line-answers.ts";
import { partition } from "#fp";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { answerLineNamesPart } from "./attendee-answer-slots.ts";
import {
  buildLineAnswerRows,
  type KeyedLineAnswerRow,
} from "./attendee-line-answers.ts";
import { attendeeNoteFeature } from "./attendee-notes.ts";
import { ATTENDEE_LOG_PREVIEW, withRefundOffer } from "./attendee-page-data.ts";
import {
  bookedPlanListingIds,
  buildAttendeePageWarnings,
} from "./attendee-warnings.ts";
import {
  contactHashesForAttendee,
  decodeContactRecordsFromRows,
  presentContactHashes,
} from "./contact-records.ts";
import { loadPreviousBookingsFromRows } from "./previous-bookings.ts";

const statusRead = fillRows(
  attendeeStatusesStatement(),
  attendeeStatuses.prime,
  attendeeStatuses.needsPrimary,
);

/** Every staff tab shows hidden answers. Only the unconditional Overview
 * needs the rest. Leave the answer text sealed until the tab passes its gate. */
export const loadAttendeeRecord = async (id: number, requestedTab: string) => {
  const scope = requestedTab === "" ? "all" : "hidden";
  const { record, answerRows, statuses } = await readPage({
    answerRows: pageRows(comparedLineAnswersStatement(id, scope)),
    record: attendeeCorePart(id, await requireRequestPrivateKey()),
    statuses: { reads: [statusRead], rows: attendeeStatuses.getAll },
  });
  if (!record) return null;
  return { ...withRefundOffer(record), answerRows, statuses };
};

export type CustomerRecord = NonNullable<
  Awaited<ReturnType<typeof loadAttendeeRecord>>
>;

/** Resolve names once for both the visible answers and the warning. */
const bannerPart = (record: CustomerRecord, key: CryptoKey) => {
  const { attendee, answerRows, bookedListings, statuses } = record;
  const slots = answerRows.map(lineSlotOfRow);
  return combinePageParts(
    {
      assigned: assignedSiteListingsPart(
        [attendee.id],
        bookedPlanListingIds(record),
      ),
      names: answerLineNamesPart(slots, bookedListingNames(bookedListings)),
      notes: attendeeNoteFeature.page.notesPartFor(attendee, key),
      parentChildren: pageRows(attendeeParentChildrenStatement(attendee.id)),
    },
    async ({ assigned, names, notes, parentChildren }) => {
      const answers = await openBookedLineAnswers(answerRows, () =>
        Promise.resolve(key),
      );
      const rows = buildLineAnswerRows(answers, names);
      const [hiddenAnswers, lineAnswers] = partition(
        (row: KeyedLineAnswerRow) => row.hidden,
      )(rows);
      const warnings = buildAttendeePageWarnings(record, {
        hasAssignedPlanSite: assigned.has(attendee.id),
        hiddenAnswers,
        parentChildren,
      });
      return { banner: { notes, statuses, warnings }, lineAnswers };
    },
  );
};

export const loadAttendeeBannerData = async (record: CustomerRecord) => {
  const { details } = await readPage({
    details: bannerPart(record, await requireRequestPrivateKey()),
  });
  return details.banner;
};

export const loadAttendeeOverview = async (record: CustomerRecord) => {
  const { attendee, statuses } = record;
  const [hashes, key] = await Promise.all([
    contactHashesForAttendee(attendee),
    requireRequestPrivateKey(),
  ]);
  const contacts = presentContactHashes(hashes);
  const { activity, atBooking, contactRows, details } = await readPage({
    activity: projectPageRows(
      attendeeActivityLogStatement(attendee.id, ATTENDEE_LOG_PREVIEW),
      decryptLogRows,
    ),
    atBooking: projectPageRows(bookedAnswersStatement(attendee.id), (rows) =>
      openBookedAnswers(rows, () => Promise.resolve(key)),
    ),
    contactRows: pageRows(
      contacts.length ? contactPreferencesStatement(contacts) : null,
    ),
    details: bannerPart(record, key),
  });
  const byHash = new Map(contactRows.map((row) => [row.contactHash, row]));
  const [contactRecords, pastOrders] = await Promise.all([
    decodeContactRecordsFromRows(hashes, byHash, key),
    loadPreviousBookingsFromRows(
      attendee.ticket_token,
      hashes,
      byHash,
      key,
      statuses,
    ),
  ]);
  return { activity, atBooking, contactRecords, ...details, ...pastOrders };
};
