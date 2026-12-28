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
} from "#features/contact-history/records.ts";
import { canCreateInvoice } from "#features/invoices/attendee-link.ts";
import { attendeeStatusesPart } from "#features/statuses/db.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { buildLineAnswerRows } from "./attendee-line-answers.ts";
import { attendeeNoteFeature } from "./attendee-notes.ts";
import { ATTENDEE_LOG_PREVIEW, withRefundOffer } from "./attendee-page-data.ts";
import { customerReservationsPart } from "./attendee-reservation-data.ts";
import {
  bookedPlanListingIds,
  buildAttendeePageWarnings,
} from "./attendee-warnings.ts";
import { loadPreviousBookingsFromRows } from "./previous-bookings.ts";

/** Stage 1 customer read: every staff tab needs hidden answers. Overview also
 * reads visible line answers in the same query. */
export const attendeeEntityPart = async (id: number, ctx: PageCtx) => {
  const key = await requireRequestPrivateKey();
  const scope = ctx.activeTabSlug === "" ? "all" : "hidden";
  return combinePageParts(
    {
      answerRows: sealedLineAnswersPart(id, scope),
      record: attendeeCorePart(id, key),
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

/** Stage 2 banner part: decrypts only hidden line answers for warnings. */
export const attendeeBannerPart = (record: CustomerRecord, key: CryptoKey) => {
  const { attendee, answerRows, listingNames, statuses } = record;
  const hiddenRows = answerRows.filter((row) => row.is_hidden === 1);
  return combinePageParts(
    {
      assigned: assignedSiteListingsPart(
        [attendee.id],
        bookedPlanListingIds(record),
      ),
      lines: namedLineAnswersPart(hiddenRows, listingNames, key),
      notes: attendeeNoteFeature.page.notesPartFor(attendee, key),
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
  const { attendee, answerRows, listingNames, statuses } = record;
  const [hashes, key] = await Promise.all([
    contactHashesForAttendee(attendee),
    requireRequestPrivateKey(),
  ]);
  const visibleRows = answerRows.filter((row) => row.is_hidden !== 1);
  return combinePageParts(
    {
      activity: attendeeActivityPart(attendee.id, ATTENDEE_LOG_PREVIEW),
      atBooking: bookedAnswersPart(attendee.id, () => Promise.resolve(key)),
      contacts: contactPreferencesPart(presentContactHashes(hashes)),
      lines: namedLineAnswersPart(visibleRows, listingNames, key),
      reservations: customerReservationsPart(record),
    },
    async ({ activity, atBooking, contacts, lines, reservations }) => {
      const [contactRecords, pastOrders] = await Promise.all([
        decodeContactRecordsFromRows(hashes, contacts, key),
        loadPreviousBookingsFromRows(
          attendee.ticket_token,
          hashes,
          contacts,
          key,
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
