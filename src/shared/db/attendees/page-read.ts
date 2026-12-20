/**
 * Single-attendee batched reads for the /admin/attendees/:id entity page.
 *
 * One batch loads the core attendee row, booking lines with listing metadata,
 * payment references, and invoices. A second helper checks child-listing links.
 */

import {
  type ExistingLine,
  lineKeyFromBooking,
} from "#db/attendees/atomic-update.ts";
import type { StoredBooking } from "#db/attendees/booking-review.ts";
import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { emailOwedColumn } from "#db/attendees/notification-flags.ts";
import { decryptAttendeeFields } from "#db/attendees/pii.ts";
import { listingAttendeeRowColumnsFrom } from "#db/attendees/queries.ts";
import {
  ATTENDEE_IDENTITY_COLUMNS,
  ATTENDEE_ROW,
  type AttendeeRowFor,
  remainingBalanceFromLedger,
} from "#db/attendees/select.ts";
import {
  combinePageParts,
  type PagePart,
  pageRows,
} from "#db/fill-together.ts";
import {
  attendeeInvoicesStatement,
  type InvoiceSummary,
} from "#db/invoices.ts";
import { selectedPaymentReferenceRowsStatement } from "#db/payment-reference-rows.ts";
import {
  type RefundPaymentReferenceSet,
  resolveRefundPaymentReferences,
} from "#db/payment-references.ts";
import { pickedColumns } from "#db/picked-columns.ts";
import { tableNode } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import {
  type RowsStatement,
  sql,
  sqlCommas,
  sqlLiteral,
  typedSql,
} from "#db/sql.ts";
import { requiredMapValue, sumOf } from "#fp";
import type { Attendee } from "#types";

/** Lightweight metadata for one listing an attendee already books. */
export type BookedListingMeta = {
  readonly active: boolean;
  readonly assignBuiltSite: boolean;
  readonly date: string;
  readonly name: string;
};

/** Map booked listing metadata into a listing-id-to-name lookup. */
export const bookedListingNames = (
  bookedListings: ReadonlyMap<number, BookedListingMeta>,
): Map<number, string> =>
  new Map([...bookedListings].map(([id, meta]) => [id, meta.name] as const));

type CoreAttendeeRow = Pick<
  AttendeeRowFor,
  "id" | "created" | "kind" | "ticket_token_index" | "pii_blob" | "status_id"
> & {
  split_logistics_agents: number;
  email_pending: number;
  webhooks_pending: number;
  email_owed: number;
  remaining_balance: number;
};

type ExistingLineWithListingRow = StoredBooking & {
  listing_active: number;
  listing_assign_built_site: number;
  listing_date: string;
  listing_name: string;
};

const CORE_ATTENDEE_COLS = sqlCommas([
  ...ATTENDEE_IDENTITY_COLUMNS,
  sql`attendee.split_logistics_agents`,
  sql`attendee.email_pending`,
  sql`attendee.webhooks_pending`,
  emailOwedColumn(),
  remainingBalanceFromLedger(ATTENDEE_ROW.id),
]);

export const BOOKED_LISTING_NAME = pickedColumns({
  listing_name: tableNode(tables.listings, "listing").name,
});

const BOOKED_LISTING_META = pickedColumns({
  listing_date: tableNode(tables.listings, "listing").date,
  listing_name: tableNode(tables.listings, "listing").name,
});

const CHILD_LISTING_NAME = pickedColumns({
  child_name: tableNode(tables.listings, "child").name,
});

/** Child listing row for an attendee's booked parents (for warnings). */
export type AttendeeParentChildRow = {
  child_id: number;
  child_name: string;
  parent_id: number;
};

/** Typed statement reading every child listing of this attendee's booked
 * listings in one indexed query, with decoded child names. */
export const attendeeParentChildrenStatement = (
  attendeeId: number,
): RowsStatement<AttendeeParentChildRow> =>
  typedSql<RowsStatement<AttendeeParentChildRow>>(
    CHILD_LISTING_NAME.decoded(
      sql`SELECT edge.parent_listing_id AS parent_id,
                 edge.child_listing_id AS child_id,
                 ${CHILD_LISTING_NAME.list}
           FROM listing_parents AS edge
           INNER JOIN listings AS child ON child.id = edge.child_listing_id
          WHERE edge.parent_listing_id IN (
            SELECT DISTINCT line.listing_id
              FROM listing_attendees AS line
             WHERE line.attendee_id = ${attendeeId} AND line.quantity > 0
          )
          ORDER BY edge.parent_listing_id, edge.child_listing_id`,
    ),
  );

/** The core attendee record plus its booking lines, booked listing metadata,
 * payment references, and invoices — loaded in one round trip. */
export type AttendeeCoreBundle = {
  readonly attendee: Attendee;
  readonly bookedListings: ReadonlyMap<number, BookedListingMeta>;
  readonly existing: ExistingLine[];
  readonly hasPaymentReference: boolean;
  readonly invoices: InvoiceSummary[];
  readonly paymentReferences: RefundPaymentReferenceSet;
};

const bookingRowOf = ({
  listing_active: _active,
  listing_assign_built_site: _assignBuiltSite,
  listing_date: _date,
  listing_name: _name,
  ...booking
}: ExistingLineWithListingRow): StoredBooking => ({
  ...booking,
  price_paid: Number(booking.price_paid),
});

const bookedListingsMapOf = (
  rows: readonly ExistingLineWithListingRow[],
): Map<number, BookedListingMeta> =>
  new Map(
    rows.map((row) => [
      row.listing_id,
      {
        active: Boolean(row.listing_active),
        assignBuiltSite: Boolean(row.listing_assign_built_site),
        date: row.listing_date,
        name: row.listing_name,
      },
    ]),
  );

const synthesizeRawAttendee = (
  core: CoreAttendeeRow,
  existing: readonly ExistingLine[],
) => {
  const realLines = existing.filter((line) => line.booking.quantity > 0);
  const primary = realLines[0]?.booking ?? existing[0]?.booking;
  const refunded =
    realLines.length > 0
      ? realLines.every((line) => Boolean(line.booking.refunded))
      : Boolean(primary?.refunded ?? false);
  const totalPaid = sumOf((line: ExistingLine) => line.booking.price_paid)([
    ...existing,
  ]);
  return {
    ...core,
    attachment_downloads: primary?.attachment_downloads ?? 0,
    checked_in: primary?.checked_in ?? 0,
    date: primary?.start_at ? primary.start_at.slice(0, 10) : null,
    end_date: primary?.end_at ? primary.end_at.slice(0, 10) : null,
    listing_id: primary?.listing_id ?? 0,
    package_group_id: primary?.package_group_id ?? 0,
    parent_listing_id: primary?.parent_listing_id ?? 0,
    price_paid: totalPaid,
    quantity: primary?.quantity ?? 0,
    refunded,
    remaining_balance: Number(core.remaining_balance),
  };
};

const attendeeRecordParts = (attendeeId: number) => ({
  coreRows: pageRows(
    typedSql<RowsStatement<CoreAttendeeRow>>(
      sql`SELECT ${CORE_ATTENDEE_COLS}
           FROM attendees AS attendee
          WHERE attendee.id = ${attendeeId}
            AND attendee.kind = ${sqlLiteral(ATTENDEE_KIND)}`,
    ),
  ),
  invoices: pageRows(attendeeInvoicesStatement(attendeeId)),
  lineRows: pageRows(
    typedSql<RowsStatement<ExistingLineWithListingRow>>(
      BOOKED_LISTING_META.decoded(
        sql`SELECT listingAttendee.id, ${listingAttendeeRowColumnsFrom("listingAttendee")},
                   ${BOOKED_LISTING_META.list},
                   listing.active AS listing_active,
                   listing.assign_built_site AS listing_assign_built_site
             FROM listing_attendees AS listingAttendee
             INNER JOIN listings AS listing ON listing.id = listingAttendee.listing_id
            WHERE listingAttendee.attendee_id = ${attendeeId}
            ORDER BY listingAttendee.start_at, listingAttendee.listing_id`,
      ),
    ),
  ),
  paymentRows: pageRows(selectedPaymentReferenceRowsStatement([attendeeId])),
});

/** A missing customer or a service event has no customer page. */
export const attendeeCorePart = (
  attendeeId: number,
  privateKey: CryptoKey,
): PagePart<AttendeeCoreBundle | null> =>
  combinePageParts(
    attendeeRecordParts(attendeeId),
    async ({ coreRows, lineRows, paymentRows, invoices }) => {
      const core = coreRows[0];
      if (core === undefined) return null;

      const existing: ExistingLine[] = lineRows.map((row) => {
        const booking = bookingRowOf(row);
        return { booking, key: lineKeyFromBooking(booking) };
      });
      const attendee = (await decryptAttendeeFields(
        synthesizeRawAttendee(core, existing),
        privateKey,
      )) as Attendee;
      const referenceMap = await resolveRefundPaymentReferences(
        [{ currentPaymentId: attendee.payment_id, id: attendee.id }],
        paymentRows,
        privateKey,
      );
      return {
        attendee,
        bookedListings: bookedListingsMapOf(lineRows),
        existing,
        hasPaymentReference:
          attendee.payment_id !== "" ||
          paymentRows.some((row) => row.payment_reference_index !== ""),
        invoices,
        paymentReferences: requiredMapValue(referenceMap, attendee.id),
      };
    },
  );
