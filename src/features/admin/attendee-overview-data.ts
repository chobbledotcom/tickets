/**
 * Batched loader for the Attendee Overview tab and its banner.
 *
 * Round trip 2 loads activity, notes, statuses, answers, parent links,
 * contacts, and built-site claims in one `queryBatch`. Round trip 3 runs only
 * when previous bookings exist.
 */

import {
  type ActivityLogEntry,
  attendeeActivityLogStatement,
  decryptLogRows,
  type StoredActivityLogEntry,
} from "#db/activity-log.ts";
import {
  type AttendeeStatus,
  attendeeStatusesStatement,
} from "#db/attendee-statuses.ts";
import {
  type AttendeeParentChildRow,
  attendeeParentChildrenStatement,
  bookedListingNames,
} from "#db/attendees/page-read.ts";
import { assignedBuiltSiteExistsStatement } from "#db/built-sites/claims.ts";
import { queryBatch, type RowsResult, resultRows } from "#db/client.ts";
import {
  type ContactPreferenceRow,
  contactPreferencesStatement,
} from "#db/contact-preferences.ts";
import { addNoteImageUrls } from "#db/image-urls.ts";
import { noteRowsStatement } from "#db/notes/queries.ts";
import { openNotes } from "#db/notes/sealing.ts";
import type { SystemNote, SystemNoteRow } from "#db/notes/types.ts";
import type { BookedAnswer } from "#db/question-types.ts";
import {
  bookedAnswersStatement,
  type ComparedLineRow,
  type ComparedRow,
  comparedLineAnswersStatement,
  openBookedAnswers,
  openBookedLineAnswers,
} from "#db/questions/attendee-answers/at-booking.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  type ActiveBookingAllocation,
  attendeeActiveAllocationsQuery,
} from "#db/stock/allocations/reads.ts";
import {
  buildLineAnswerRows,
  type KeyedLineAnswerRow,
} from "#routes/admin/attendee-line-answers.ts";
import {
  ATTENDEE_LOG_PREVIEW,
  type LoadedAttendee,
} from "#routes/admin/attendee-page-data.ts";
import {
  type AttendeePageWarnings,
  bookedPlanListingIds,
  buildAttendeePageWarnings,
} from "#routes/admin/attendee-warnings.ts";
import {
  contactHashesForAttendee,
  decodeContactRecordsFromRows,
  presentContactHashes,
} from "#routes/admin/contact-records.ts";
import { loadPreviousBookingsFromRows } from "#routes/admin/previous-bookings.ts";
import { requireValue } from "#shared/required-value.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import type {
  ContactRecordsByChannel,
  PreviousBooking,
} from "#templates/admin/attendee-page.tsx";

/** Everything the Overview tab and Banner render after Round trip 1. */
export type AttendeeOverviewBundle = {
  readonly activity: ActivityLogEntry[];
  readonly atBooking: BookedAnswer[];
  readonly contactRecords: ContactRecordsByChannel;
  readonly lineAnswers: KeyedLineAnswerRow[];
  readonly notes: SystemNote[];
  readonly pastOrderCount: number;
  readonly pastOrderValue: number;
  readonly previousBookings: PreviousBooking[];
  readonly statuses: AttendeeStatus[];
  readonly stockAllocations: readonly ActiveBookingAllocation[];
  readonly warnings: AttendeePageWarnings;
};

const batchRows = <Row>(result: RowsResult<Row> | undefined): Row[] =>
  resultRows<Row>(requireValue(result, "Overview batch missing result"));

/** Run the Round trip 2 batch, appending optional contact-preference,
 * built-site, and warehouse allocation statements only when needed. */
const fetchOverviewBatchRows = async (
  attendeeId: number,
  contactHashes: readonly string[],
  planIds: readonly number[],
) => {
  const hasContacts = contactHashes.length > 0;
  const hasPlans = planIds.length > 0;
  const hasWarehouse = settingsRead.features.warehouse;
  const [
    activityRes,
    noteRes,
    statusRes,
    bookedRes,
    lineRes,
    parentRes,
    ...optional
  ] = await queryBatch([
    attendeeActivityLogStatement(attendeeId, ATTENDEE_LOG_PREVIEW),
    noteRowsStatement("attendee", [attendeeId]),
    attendeeStatusesStatement(),
    bookedAnswersStatement(attendeeId),
    comparedLineAnswersStatement(attendeeId, "all"),
    attendeeParentChildrenStatement(attendeeId),
    ...(hasContacts ? [contactPreferencesStatement(contactHashes)] : []),
    ...(hasPlans
      ? [assignedBuiltSiteExistsStatement(attendeeId, planIds)]
      : []),
    ...(hasWarehouse ? [attendeeActiveAllocationsQuery(attendeeId)] : []),
  ]);
  const contactOffset = Number(hasContacts);
  const planOffset = contactOffset + Number(hasPlans);
  const contactRes = hasContacts ? optional[0] : undefined;
  const siteRes = hasPlans ? optional[contactOffset] : undefined;
  const stockRes = hasWarehouse ? optional[planOffset] : undefined;
  return {
    activityRows: batchRows<StoredActivityLogEntry>(activityRes),
    bookedRows: batchRows<ComparedRow>(bookedRes),
    contactRows: contactRes ? resultRows<ContactPreferenceRow>(contactRes) : [],
    hasAssignedPlanSite: siteRes ? siteRes.rows.length > 0 : false,
    lineRows: batchRows<ComparedLineRow>(lineRes),
    noteRows: batchRows<SystemNoteRow>(noteRes),
    parentChildren: batchRows<AttendeeParentChildRow>(parentRes),
    statuses: batchRows<AttendeeStatus>(statusRes),
    stockAllocations: stockRes
      ? resultRows<ActiveBookingAllocation>(stockRes)
      : [],
  };
};

/** Load all Overview and Banner data for one already-loaded attendee in 1–2
 * batched round trips (2 only when previous bookings exist). */
export const loadAttendeeOverviewBatch = async (
  entity: LoadedAttendee,
): Promise<AttendeeOverviewBundle> => {
  const { attendee, bookedListings } = entity;
  const [hashes, privateKey] = await Promise.all([
    contactHashesForAttendee(attendee),
    requireRequestPrivateKey(),
  ]);
  const presentHashes = presentContactHashes(hashes);
  const planIds = bookedPlanListingIds(entity);

  const fetched = await fetchOverviewBatchRows(
    attendee.id,
    presentHashes,
    planIds,
  );
  const contactRowsByHash = new Map(
    fetched.contactRows.map((row) => [row.contactHash, row]),
  );
  const knownListingNames = bookedListingNames(bookedListings);
  const keyReader = () => Promise.resolve(privateKey);

  const openNotesWithImages = async (): Promise<SystemNote[]> => {
    const notes = await openNotes(fetched.noteRows, privateKey);
    await addNoteImageUrls(notes);
    return notes;
  };
  const openAndBuildLineAnswers = async () => {
    const allLineAnswers = await openBookedLineAnswers(
      fetched.lineRows,
      keyReader,
    );
    const [lineAnswers, hiddenAnswers] = await Promise.all([
      buildLineAnswerRows(
        allLineAnswers.filter((answer) => !answer.hidden),
        knownListingNames,
      ),
      buildLineAnswerRows(
        allLineAnswers.filter((answer) => answer.hidden),
        knownListingNames,
      ),
    ]);
    return { hiddenAnswers, lineAnswers };
  };

  const [
    activity,
    notes,
    atBooking,
    { hiddenAnswers, lineAnswers },
    contactRecords,
    pastOrders,
  ] = await Promise.all([
    decryptLogRows(fetched.activityRows),
    openNotesWithImages(),
    openBookedAnswers(fetched.bookedRows, keyReader),
    openAndBuildLineAnswers(),
    decodeContactRecordsFromRows(hashes, contactRowsByHash, privateKey),
    loadPreviousBookingsFromRows(
      attendee.ticket_token,
      hashes,
      contactRowsByHash,
      privateKey,
      fetched.statuses,
    ),
  ]);

  return {
    activity,
    atBooking,
    contactRecords,
    lineAnswers,
    notes,
    ...pastOrders,
    statuses: fetched.statuses,
    stockAllocations: fetched.stockAllocations,
    warnings: buildAttendeePageWarnings(entity, {
      hasAssignedPlanSite: fetched.hasAssignedPlanSite,
      hiddenAnswers,
      parentChildren: fetched.parentChildren,
    }),
  };
};
