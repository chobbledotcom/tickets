/** The warnings about an attendee: facts about the stored booking that the
 * operator must see. They come from the booking each time, so a warning goes
 * away when the booking no longer needs it. No one can dismiss one.
 *
 * Each kind reads the whole list of attendees at once, so a list page costs
 * the same few reads as one attendee page. */

import { linePair, type TicketPair } from "#booking/ticket-moves.ts";
import { getBookedLines } from "#db/attendees/booked-lines.ts";
import {
  type AttendeeCoreBundle,
  type AttendeeParentChildRow,
  attendeeParentChildrenStatement,
  bookedListingNames,
} from "#db/attendees/page-read.ts";
import {
  getPlanSaleRows,
  type PlanSaleRow,
} from "#db/attendees/plan-sale-rows.ts";
import {
  assignedBuiltSiteExistsStatement,
  assignedSiteListings,
} from "#db/built-sites/claims.ts";
import { pageRows, readPage } from "#db/fill-together.ts";
import { listingChildren } from "#db/listing-parents.ts";
import { getAllListings } from "#db/listings/records.ts";
import { noteRowsStatement } from "#db/notes/queries.ts";
import { openNotes } from "#db/notes/sealing.ts";
import type { SystemNote } from "#db/notes/types.ts";
import {
  getAttendeeIdsWithPaymentReference,
  type RefundPaymentReferenceSource,
} from "#db/payment-references.ts";
import {
  comparedLineAnswersStatement,
  openBookedLineAnswers,
} from "#db/questions/attendee-answers/at-booking.ts";
import {
  countHiddenLineAnswers,
  hiddenLineCountsPart,
} from "#db/questions/attendee-answers/hidden.ts";
import { readBatch } from "#db/read.ts";
import {
  fieldById,
  groupToMap,
  mapNotNullish,
  requiredMapValue,
  unique,
} from "#fp";
import { mapMapValues } from "#shared/fp-records.ts";
import { isIncompletePayment } from "#shared/incomplete-payment.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import type { Attendee, Listing } from "#types";
import {
  buildLineAnswerRows,
  type KeyedLineAnswerRow,
} from "./attendee-line-answers.ts";

/** One warning about an attendee. */
export type AttendeeWarning =
  /** Answers for tickets that the booking no longer takes. */
  | { kind: "hidden_answers"; count: number }
  /** A parent listing booked without one of its child listings. */
  | { kind: "parent_without_child"; parent: string; children: string[] }
  /** A paid site plan whose buyer has no site. */
  | { kind: "plan_without_site"; listings: string[] };

type WarningKind = AttendeeWarning["kind"];

/** The warnings of each attendee in a list that has some. */
export type WarningsByAttendee = ReadonlyMap<
  number,
  readonly AttendeeWarning[]
>;

/** Reads which of the given attendees hold a payment reference. */
type PaymentReferenceRead = (
  attendees: readonly RefundPaymentReferenceSource[],
) => Promise<ReadonlySet<number>>;

type WarningListing = Pick<Listing, "id" | "name" | "assignBuiltSite">;
type BrowserWarningLine = Pick<
  Attendee,
  "id" | "listing_id" | "quantity" | "payment_id"
>;

/** What every kind reads from: the attendees, the lines that they book, and
 * every listing with its name. */
type WarningSubject = {
  hiddenCounts: ReadonlyMap<number, number>;
  bookedListingIds: readonly number[];
  /** The decrypted payment id of each attendee, from the caller's rows. */
  attendees: readonly RefundPaymentReferenceSource[];
  booked: readonly TicketPair[];
  listings: readonly WarningListing[];
  names: ReadonlyMap<number, string>;
  readPaymentReferences: PaymentReferenceRead;
};

/** One kind's warnings for each attendee. An attendee with none is absent. */
type WarningOf<K extends WarningKind> = Extract<AttendeeWarning, { kind: K }>;

type WarningLoader<K extends WarningKind> = (
  subject: WarningSubject,
) => Map<number, WarningOf<K>[]> | Promise<Map<number, WarningOf<K>[]>>;

/** The booked parents of one attendee that hold none of their children. */
const parentsWithoutChild = (
  bookedIds: readonly number[],
  childIdsByParent: ReadonlyMap<number, readonly number[]>,
  names: ReadonlyMap<number, string>,
  childNames = names,
): WarningOf<"parent_without_child">[] => {
  const booked = new Set(bookedIds);
  return mapNotNullish((listingId: number) => {
    const children = childIdsByParent.get(listingId);
    if (!children?.length || children.some((id) => booked.has(id))) return null;
    return {
      children: children.map((id) => requiredMapValue(childNames, id)),
      kind: "parent_without_child" as const,
      parent: requiredMapValue(names, listingId),
    };
  })(booked);
};

/** The plan warning for one buyer, or null when the buyer needs none. One
 * site serves every plan row the buyer holds. A refunded plan's claim still
 * holds the site, so the claim check reads every plan row. Each row has its
 * own refund and sale, so each row decides if it owes a site. A sale that
 * never completed cannot owe a site. */
const planWarningOrNull = (
  rows: readonly PlanSaleRow[],
  hasPaymentReference: boolean,
  hasSite: boolean,
  names: ReadonlyMap<number, string>,
): WarningOf<"plan_without_site"> | null => {
  const owed = rows.filter(
    (row) =>
      row.quantity >= 1 &&
      !row.refunded &&
      !isIncompletePayment(row, true, hasPaymentReference),
  );
  if (owed.length === 0 || hasSite) return null;
  return {
    kind: "plan_without_site",
    listings: unique(
      owed.map((row) => requiredMapValue(names, row.listing_id)),
    ),
  };
};

const WARNING_LOADERS: { [K in WarningKind]: WarningLoader<K> } = {
  hidden_answers: ({ hiddenCounts }) =>
    mapMapValues(hiddenCounts, (count) => [
      { count, kind: "hidden_answers" as const },
    ]),
  parent_without_child: async ({ booked, bookedListingIds, names }) => {
    if (booked.length === 0) return new Map();
    const childIdsByParent =
      await listingChildren.getIdsByKeys(bookedListingIds);
    const byAttendee = groupToMap(
      (line: TicketPair) => line.attendeeId,
      (line: TicketPair) => line.listingId,
    )(booked);
    return new Map(
      [...byAttendee]
        .map(
          ([id, bookedIds]): [number, WarningOf<"parent_without_child">[]] => [
            id,
            parentsWithoutChild(bookedIds, childIdsByParent, names),
          ],
        )
        .filter(([, warnings]) => warnings.length > 0),
    );
  },
  plan_without_site: async ({
    attendees,
    booked,
    listings,
    names,
    readPaymentReferences,
  }) => {
    const planIds = new Set(
      listings.filter((l) => l.assignBuiltSite).map((l) => l.id),
    );
    const buyerIds = unique(
      booked
        .filter((line) => planIds.has(line.listingId))
        .map((line) => line.attendeeId),
    );
    if (buyerIds.length === 0) return new Map();
    const buyers = new Set(buyerIds);
    const [rows, withReference, assigned] = await Promise.all([
      getPlanSaleRows(buyerIds, [...planIds]),
      readPaymentReferences(
        attendees.filter((attendee) => buyers.has(attendee.id)),
      ),
      assignedSiteListings(buyerIds, [...planIds]),
    ]);
    const planRows = Map.groupBy(rows, (row) => row.id);
    return new Map(
      [...planRows].flatMap(
        ([id, buyerRows]): [number, WarningOf<"plan_without_site">[]][] => {
          const warning = planWarningOrNull(
            buyerRows,
            withReference.has(id),
            buyerRows.some((row) => assigned.get(id)?.has(row.listing_id)),
            names,
          );
          return warning === null ? [] : [[id, [warning]]];
        },
      ),
    );
  },
};

const warningsForLines = async (
  facts: Omit<WarningSubject, "names">,
): Promise<Map<number, AttendeeWarning[]>> => {
  const subject = { ...facts, names: fieldById("name")(facts.listings) };
  const byKind = await Promise.all(
    Object.values(WARNING_LOADERS).map((load) => load(subject)),
  );
  return groupToMap(
    ([attendeeId]: [number, AttendeeWarning]) => attendeeId,
    ([, warning]: [number, AttendeeWarning]) => warning,
  )(
    byKind.flatMap((found) =>
      [...found].flatMap(([id, warnings]) =>
        warnings.map((warning): [number, AttendeeWarning] => [id, warning]),
      ),
    ),
  );
};

const warningIds = <Key extends string, Row extends Record<Key, number>>(
  rows: readonly Row[],
  key: Key,
) => unique(rows.map((row) => row[key]));

/** A listing roster supplies only its own lines. Check each whole order. */
export const loadAttendeeWarnings = async (
  attendees: readonly RefundPaymentReferenceSource[],
  readPaymentReferences: PaymentReferenceRead,
): Promise<Map<number, AttendeeWarning[]>> => {
  const attendeeIds = warningIds(attendees, "id");
  const [booked, listings, hiddenCounts] = await Promise.all([
    getBookedLines(attendeeIds),
    getAllListings(),
    countHiddenLineAnswers(attendeeIds),
  ]);
  return warningsForLines({
    attendees,
    booked,
    bookedListingIds: warningIds(booked, "listingId"),
    hiddenCounts,
    listings,
    readPaymentReferences,
  });
};

/** Even with a filter, browser rows cover each order in full. */
export const loadBrowserNotesAndWarnings = async (
  attendees: readonly BrowserWarningLine[],
  listings: readonly WarningListing[],
  privateKey: CryptoKey,
): Promise<{ warnings: WarningsByAttendee; systemNotes: SystemNote[] }> => {
  const attendeeIds = warningIds(attendees, "id");
  const booked = mapNotNullish((line: BrowserWarningLine) =>
    line.quantity > 0 ? linePair(line) : null,
  )(attendees);
  const bookedListingIds = warningIds(booked, "listingId");
  const parts = {
    hiddenCounts: hiddenLineCountsPart(attendeeIds),
    notes: pageRows(
      attendeeIds.length ? noteRowsStatement("attendee", attendeeIds) : null,
    ),
  };
  const { hiddenCounts, notes } = await listingChildren.withLinks(
    bookedListingIds,
    (links) => readPage(parts, links),
  );
  const [systemNotes, warnings] = await Promise.all([
    openNotes(notes, privateKey),
    warningsForLines({
      attendees,
      booked,
      bookedListingIds,
      hiddenCounts,
      listings,
      readPaymentReferences: getAttendeeIdsWithPaymentReference,
    }),
  ]);
  return { systemNotes, warnings };
};

/** The warnings on the attendee page, and the hidden answers that the page
 * lists. The answers are read only when there are some. */
export type AttendeePageWarnings = {
  hiddenAnswers: KeyedLineAnswerRow[];
  warnings: AttendeeWarning[];
};

/** Pre-loaded attendee facts that compute every single-attendee warning with
 * zero extra reads of `listing_attendees`, `listings`, or `processed_payments`. */
export type SingleAttendeeWarningSubject = Pick<
  AttendeeCoreBundle,
  "attendee" | "bookedListings" | "existing" | "hasPaymentReference"
>;

/** Every plan listing id on this attendee's stored rows (including refunded
 * rows, since a claim recorded on a refunded plan still serves the buyer). */
export const bookedPlanListingIds = ({
  bookedListings,
  existing,
}: Pick<
  SingleAttendeeWarningSubject,
  "bookedListings" | "existing"
>): number[] =>
  unique(
    existing
      .filter(
        ({ booking }) =>
          bookedListings.get(booking.listing_id)?.assignBuiltSite === true,
      )
      .map(({ booking }) => booking.listing_id),
  );

/** Build the single-attendee banner warnings from already-fetched facts. */
export const buildAttendeePageWarnings = (
  subject: SingleAttendeeWarningSubject,
  facts: {
    readonly hasAssignedPlanSite: boolean;
    readonly hiddenAnswers: KeyedLineAnswerRow[];
    readonly parentChildren: readonly AttendeeParentChildRow[];
  },
): AttendeePageWarnings => {
  const { attendee, bookedListings, existing, hasPaymentReference } = subject;
  const names = bookedListingNames(bookedListings);
  const bookedIds = existing
    .filter(({ booking }) => booking.quantity > 0)
    .map(({ booking }) => booking.listing_id);
  const childIdsByParent = groupToMap(
    (row: AttendeeParentChildRow) => row.parent_id,
    (row) => row.child_id,
  )(facts.parentChildren);
  const childNames = new Map(
    facts.parentChildren.map((row) => [row.child_id, row.child_name]),
  );
  const planIds = new Set(bookedPlanListingIds(subject));
  const planRows: PlanSaleRow[] = existing
    .filter(({ booking }) => planIds.has(booking.listing_id))
    .map(({ booking }) => ({
      id: attendee.id,
      listing_id: booking.listing_id,
      price_paid: String(booking.price_paid),
      quantity: booking.quantity,
      refunded: Boolean(booking.refunded),
      remaining_balance: attendee.remaining_balance,
    }));
  const planWarning =
    planRows.length === 0
      ? null
      : planWarningOrNull(
          planRows,
          hasPaymentReference,
          facts.hasAssignedPlanSite,
          names,
        );
  const warnings: AttendeeWarning[] = [
    ...(facts.hiddenAnswers.length > 0
      ? [{ count: facts.hiddenAnswers.length, kind: "hidden_answers" as const }]
      : []),
    ...parentsWithoutChild(bookedIds, childIdsByParent, names, childNames),
    ...(planWarning === null ? [] : [planWarning]),
  ];
  return { hiddenAnswers: facts.hiddenAnswers, warnings };
};

/** Load warnings for one attendee on non-Overview tabs in a single batch,
 * reusing its already-loaded booking lines, listing metadata, and payment
 * reference state. */
export const loadAttendeePageWarnings = async (
  subject: SingleAttendeeWarningSubject,
): Promise<AttendeePageWarnings> => {
  const planIds = bookedPlanListingIds(subject);
  const listingNames = bookedListingNames(subject.bookedListings);
  const baseStatements = [
    attendeeParentChildrenStatement(subject.attendee.id),
    comparedLineAnswersStatement(subject.attendee.id, "hidden"),
  ] as const;
  const [parentChildren, hiddenRows, siteRows] =
    planIds.length > 0
      ? await readBatch([
          ...baseStatements,
          assignedBuiltSiteExistsStatement(subject.attendee.id, planIds),
        ])
      : [...(await readBatch(baseStatements)), []];
  const hiddenAnswers = await buildLineAnswerRows(
    await openBookedLineAnswers(hiddenRows, requireRequestPrivateKey),
    listingNames,
  );
  return buildAttendeePageWarnings(subject, {
    hasAssignedPlanSite: siteRows.length > 0,
    hiddenAnswers,
    parentChildren,
  });
};
