/** The warnings about an attendee: facts about the stored booking that the
 * operator must see. They come from the booking each time, so a warning goes
 * away when the booking no longer needs it. No one can dismiss one.
 *
 * Each kind reads the whole list of attendees at once, so a list page costs
 * the same few reads as one attendee page. */

import type { TicketPair } from "#booking/ticket-moves.ts";
import type { ExistingLine } from "#db/attendees/atomic-update.ts";
import { getBookedLines } from "#db/attendees/booked-lines.ts";
import {
  type AttendeeParentChildRow,
  attendeeParentChildrenStatement,
  type BookedListingMeta,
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
import { hydrateListingLinks, listingChildren } from "#db/listing-parents.ts";
import { getAllListings } from "#db/listings/records.ts";
import {
  getAttendeeIdsWithPaymentReference,
  type RefundPaymentReferenceSource,
} from "#db/payment-references.ts";
import {
  comparedLineAnswersStatement,
  openBookedLineAnswers,
} from "#db/questions/attendee-answers/at-booking.ts";
import { countHiddenLineAnswers } from "#db/questions/attendee-answers/hidden.ts";
import { readBatch } from "#db/read.ts";
import { compact, fieldById, groupToMap, requiredMapValue, unique } from "#fp";
import { isIncompletePayment } from "#shared/incomplete-payment.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import type { Attendee, ListingWithCount } from "#types";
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

/** What every kind reads from: the attendees, the lines that they book, and
 * every listing with its name. */
type WarningSubject = {
  attendeeIds: readonly number[];
  /** The decrypted payment id of each attendee, from the caller's rows. */
  attendees: readonly RefundPaymentReferenceSource[];
  booked: readonly TicketPair[];
  listings: readonly ListingWithCount[];
  names: ReadonlyMap<number, string>;
  readPaymentReferences: PaymentReferenceRead;
};

/** One kind's warnings for each attendee. An attendee with none is absent. */
type WarningOf<K extends WarningKind> = Extract<AttendeeWarning, { kind: K }>;

type WarningLoader<K extends WarningKind> = (
  subject: WarningSubject,
) => Promise<Map<number, WarningOf<K>[]>>;

/** The booked parents of one attendee that hold none of their children. */
const parentsWithoutChild = (
  bookedIds: readonly number[],
  childrenByParent: ReadonlyMap<
    number,
    readonly { id: number; name: string }[]
  >,
  names: ReadonlyMap<number, string>,
): WarningOf<"parent_without_child">[] =>
  compact(
    unique([...bookedIds]).map((listingId) => {
      const children = childrenByParent.get(listingId);
      return children === undefined ||
        children.some((child) => bookedIds.includes(child.id))
        ? null
        : {
            children: children.map((child) => child.name),
            kind: "parent_without_child",
            parent: requiredMapValue(names, listingId),
          };
    }),
  );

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
  hidden_answers: async ({ attendeeIds }) =>
    new Map(
      [...(await countHiddenLineAnswers(attendeeIds))].map(([id, count]) => [
        id,
        [{ count, kind: "hidden_answers" }],
      ]),
    ),
  parent_without_child: async ({ booked, names }) => {
    if (booked.length === 0) return new Map();
    const { listingsByKey } = await hydrateListingLinks(
      listingChildren,
      unique(booked.map((line) => line.listingId)),
    );
    const byAttendee = groupToMap(
      (line: TicketPair) => line.attendeeId,
      (line: TicketPair) => line.listingId,
    )(booked);
    return new Map(
      [...byAttendee]
        .map(
          ([id, bookedIds]): [number, WarningOf<"parent_without_child">[]] => [
            id,
            parentsWithoutChild(bookedIds, listingsByKey, names),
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
    const planRows = groupToMap(
      (row: PlanSaleRow) => row.id,
      (row: PlanSaleRow) => row,
    )(rows);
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

/** Every warning for each attendee in the list, in the order of the kinds. An
 * attendee with none is absent. The caller passes the rows it already
 * decrypted, so no warning decrypts an attendee. A caller that already holds
 * the payment references of every attendee in the list gives them here, so
 * the load does not read them again. */
export const loadAttendeeWarnings = async (
  attendees: readonly RefundPaymentReferenceSource[],
  readPaymentReferences: PaymentReferenceRead = getAttendeeIdsWithPaymentReference,
): Promise<Map<number, AttendeeWarning[]>> => {
  const attendeeIds = unique(attendees.map(({ id }) => id));
  const [booked, listings] = await Promise.all([
    getBookedLines(attendeeIds),
    getAllListings(),
  ]);
  const subject = {
    attendeeIds,
    attendees,
    booked,
    listings,
    names: fieldById("name")(listings),
    readPaymentReferences,
  };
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

/** The warnings on the attendee page, and the hidden answers that the page
 * lists. The answers are read only when there are some. */
export type AttendeePageWarnings = {
  hiddenAnswers: KeyedLineAnswerRow[];
  warnings: AttendeeWarning[];
};

/** Pre-loaded attendee facts that compute every single-attendee warning with
 * zero extra reads of `listing_attendees`, `listings`, or `processed_payments`. */
export type SingleAttendeeWarningSubject = {
  readonly attendee: Pick<Attendee, "id" | "remaining_balance">;
  readonly bookedListings: ReadonlyMap<number, BookedListingMeta>;
  readonly existing: readonly ExistingLine[];
  readonly hasPaymentReference: boolean;
};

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
  const childrenByParent = groupToMap(
    (row: AttendeeParentChildRow) => row.parent_id,
    (row) => ({ id: row.child_id, name: row.child_name }),
  )([...facts.parentChildren]);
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
    ...parentsWithoutChild(bookedIds, childrenByParent, names),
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
