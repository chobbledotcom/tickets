/** The customer record supplies the ids for the banner and the active tab. */

import { attendeeActivityPart } from "#db/activity-log.ts";
import {
  attendeeCorePart,
  attendeeParentChildrenPart,
  bookedListingNames,
} from "#db/attendees/page-read.ts";
import { contactPreferencesPart } from "#db/contact-preferences.ts";
import {
  combinePageParts,
  knownPart,
  type PagePart,
  readPage,
  readPart,
} from "#db/fill-together.ts";
import { packagePathsPart } from "#db/groups.ts";
import {
  bookedAnswersPart,
  sealedLineAnswersPart,
} from "#db/questions/attendee-answers/at-booking.ts";
import { namedLineAnswersPart } from "#db/questions/attendee-answers/names.ts";
import { assignedSiteListingsPart } from "#features/built-sites/claims.ts";
import {
  contactHashesForAttendee,
  decodeContactRecordsFromRows,
  presentContactHashes,
} from "#features/contact-history/records.ts";
import { attendeeStatusesPart } from "#features/statuses/db.ts";
import { partition } from "#fp";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import {
  buildLineAnswerRows,
  type KeyedLineAnswerRow,
} from "./attendee-line-answers.ts";
import { attendeeNoteFeature } from "./attendee-notes.ts";
import {
  ATTENDEE_LOG_PREVIEW,
  type PackagePath,
  withRefundOffer,
} from "./attendee-page-data.ts";
import {
  type EditQuestions,
  questionsForAttendeePart,
} from "./attendee-questions.ts";
import { customerReservationsPart } from "./attendee-reservation-data.ts";
import {
  bookedPlanListingIds,
  buildAttendeePageWarnings,
} from "./attendee-warnings.ts";
import { loadPreviousBookingsFromRows } from "./previous-bookings.ts";

type EditPaths = PackagePath[];

/** Every staff tab shows hidden answers. Only Overview needs the rest. */
export const loadAttendeeRecord = async (id: number, requestedTab: string) => {
  const key = await requireRequestPrivateKey();
  const scope = requestedTab === "" ? "all" : "hidden";
  const editParts =
    requestedTab === "edit"
      ? {
          editPaths: packagePathsPart(),
          editSelection: questionsForAttendeePart(id, key),
        }
      : {
          editPaths: knownPart<EditPaths | null>(null),
          editSelection: knownPart<EditQuestions | null>(null),
        };
  const { record, answerRows, statuses, editPaths, editSelection } =
    await readPage({
      answerRows: sealedLineAnswersPart(id, scope),
      record: attendeeCorePart(id, key),
      statuses: attendeeStatusesPart(),
      ...editParts,
    });
  if (!record) return null;
  return {
    ...withRefundOffer(record),
    answerRows,
    listingNames: bookedListingNames(record.bookedListings),
    statuses,
    ...(editPaths === null || editSelection === null
      ? {}
      : { editInputs: { paths: editPaths, selection: editSelection } }),
  };
};

export type CustomerRecord = NonNullable<
  Awaited<ReturnType<typeof loadAttendeeRecord>>
>;

/** The warning and the order share one set of answers. */
export const attendeeBannerPart = (record: CustomerRecord, key: CryptoKey) => {
  const { attendee, answerRows, listingNames, statuses } = record;
  const parts = {
    assigned: assignedSiteListingsPart(
      [attendee.id],
      bookedPlanListingIds(record),
    ),
    lines: namedLineAnswersPart(answerRows, listingNames, key),
    notes: attendeeNoteFeature.page.notesPartFor(attendee, key),
    parentChildren: attendeeParentChildrenPart(attendee.id),
  };
  return combinePageParts(
    parts,
    ({ assigned, lines, notes, parentChildren }) => {
      const rows = buildLineAnswerRows(lines.answers, lines.names);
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
  const key = await requireRequestPrivateKey();
  return readPart(attendeeBannerPart(record, key));
};

/** Read a tab and its warnings together once the record supplies their ids. */
export const readWithBanner = async <Data>(
  entity: CustomerRecord,
  part: PagePart<Data>,
) => {
  const { header, details } = await readPage({
    details: part,
    header: attendeeBannerPart(entity, await requireRequestPrivateKey()),
  });
  return { banner: header.banner, details };
};

export const loadAttendeeOverview = async (record: CustomerRecord) => {
  const { attendee, statuses } = record;
  const [hashes, key] = await Promise.all([
    contactHashesForAttendee(attendee),
    requireRequestPrivateKey(),
  ]);
  const { activity, atBooking, contacts, details, reservations } =
    await readPage({
      activity: attendeeActivityPart(attendee.id, ATTENDEE_LOG_PREVIEW),
      atBooking: bookedAnswersPart(attendee.id, () => Promise.resolve(key)),
      contacts: contactPreferencesPart(presentContactHashes(hashes)),
      details: attendeeBannerPart(record, key),
      reservations: customerReservationsPart(record),
    });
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
    banner: details.banner,
    details: {
      activity,
      atBooking,
      contactRecords,
      lineAnswers: details.lineAnswers,
      reservations,
      ...pastOrders,
    },
  };
};
