/** The customer record supplies the ids for the banner and the active tab. */

import { attendeeActivityPart } from "#db/activity-log.ts";
import { balanceStateOf } from "#db/attendees/balance.ts";
import {
  attendeeCorePart,
  attendeeParentChildrenPart,
  bookedListingNames,
} from "#db/attendees/page-read.ts";
import { contactPreferencesPart } from "#db/contact-preferences.ts";
import { combinePageParts } from "#db/fill-together.ts";
import {
  bookedAnswersPart,
  sealedLineAnswersPart,
} from "#db/questions/attendee-answers/at-booking.ts";
import { namedLineAnswersPart } from "#db/questions/attendee-answers/names.ts";
import type { PageCtx } from "#features/admin/entity-pages.ts";
import { assignedSiteListingsPart } from "#features/built-sites/claims.ts";
import {
  contactHashesForAttendee,
  decodeContactRecordsFromRows,
  presentContactHashes,
} from "#features/contact-history/db.ts";
import { canCreateInvoice } from "#features/invoices/attendee-link.ts";
import { attendeeStatusesPart } from "#features/statuses/db.ts";
import { buildLineAnswerRows } from "./line-answers.ts";
import { attendeeNoteFeature } from "./notes.ts";
import { ATTENDEE_LOG_PREVIEW, withRefundOffer } from "./page-data.ts";
import { loadPreviousBookingsFromRows } from "./previous-bookings.ts";
import { customerReservationsPart } from "./reservation-data.ts";
import { bookedPlanListingIds, buildAttendeePageWarnings } from "./warnings.ts";

/** Stage 1 customer read: every staff tab needs hidden answers. Overview also
 * reads visible line answers in the same query. */
export const attendeeEntityPart = (id: number, ctx: PageCtx) => {
  const scope = ctx.activeTabSlug === "" ? "all" : "hidden";
  return combinePageParts(
    {
      answerRows: sealedLineAnswersPart(id, scope),
      record: attendeeCorePart(id),
      statuses: attendeeStatusesPart(),
    },
    ({ answerRows, record, statuses }) => {
      if (!record) return null;
      const balance = balanceStateOf(record.attendee);
      return {
        ...withRefundOffer(record),
        answerRows,
        balance,
        canCreateInvoice: canCreateInvoice({
          balance,
          hasNewInvoice: record.invoices.some(
            (invoice) => invoice.status === "new",
          ),
        }),
        listingNames: bookedListingNames(record.bookedListings),
        statuses,
      };
    },
  );
};

export type CustomerRecord = NonNullable<
  Awaited<ReturnType<Awaited<ReturnType<typeof attendeeEntityPart>>["rows"]>>
>;

const namedAnswerLinesFor = (record: CustomerRecord, hidden: boolean) =>
  namedLineAnswersPart(
    record.answerRows.filter((row) => (row.is_hidden === 1) === hidden),
    record.listingNames,
  );

/** Stage 2 banner part: decrypts only hidden line answers for warnings. */
export const attendeeBannerPart = (record: CustomerRecord) => {
  const { attendee, statuses } = record;
  return combinePageParts(
    {
      assigned: assignedSiteListingsPart(
        [attendee.id],
        bookedPlanListingIds(record),
      ),
      lines: namedAnswerLinesFor(record, true),
      notes: attendeeNoteFeature.page.notesPartFor(attendee),
      parentChildren: attendeeParentChildrenPart(attendee.id),
    },
    ({ assigned, lines, notes, parentChildren }) => {
      const hiddenAnswers = buildLineAnswerRows(lines.answers, lines.names);
      const warnings = buildAttendeePageWarnings(record, {
        hasAssignedPlanSite: assigned.has(attendee.id),
        hiddenAnswers,
        parentChildren,
      });
      return { notes, statuses, warnings };
    },
  );
};

/** Stage 2 Overview part: shares the Stage 2 batch with `postBannerPart` and
 * decrypts only visible line answers so nothing is decrypted twice. */
export const attendeeOverviewPart = async (record: CustomerRecord) => {
  const { attendee, statuses } = record;
  const hashes = await contactHashesForAttendee(attendee);
  return combinePageParts(
    {
      activity: attendeeActivityPart(attendee.id, ATTENDEE_LOG_PREVIEW),
      atBooking: bookedAnswersPart(attendee.id),
      contacts: contactPreferencesPart(presentContactHashes(hashes)),
      lines: namedAnswerLinesFor(record, false),
      reservations: customerReservationsPart(record),
    },
    async ({ activity, atBooking, contacts, lines, reservations }) => {
      const [contactRecords, pastOrders] = await Promise.all([
        decodeContactRecordsFromRows(hashes, contacts),
        loadPreviousBookingsFromRows(
          attendee.ticket_token,
          hashes,
          contacts,
          statuses,
        ),
      ]);
      return {
        activity,
        atBooking,
        contactRecords,
        lineAnswers: buildLineAnswerRows(lines.answers, lines.names),
        reservations,
        ...pastOrders,
      };
    },
  );
};
