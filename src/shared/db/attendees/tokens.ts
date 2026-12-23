/**
 * Ticket-token lookups for attendees.
 */

import { hmacHashSync } from "#crypto/hashing.ts";
import type { BlindIndex } from "#crypto/sealed.ts";
import type {
  AttendeeWithBookings,
  ListingAttendeeRow,
  TokenBookingRow,
} from "#db/attendee-types.ts";
import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { emailOwedColumn } from "#db/attendees/notification-flags.ts";
import { BOOKED_LISTING_NAME } from "#db/attendees/page-read.ts";
import { listingAttendeeRowColumnsFrom } from "#db/attendees/queries.ts";
import {
  ATTENDEE_IDENTITY_COLUMNS,
  ATTENDEE_ROW,
  remainingBalanceFromLedger,
} from "#db/attendees/select.ts";
import { primaryPageRows, projectPart } from "#db/fill-together.ts";
import { readBatch } from "#db/read.ts";
import {
  type RowsStatement,
  type SqlStatement,
  sql,
  sqlCommas,
  sqlList,
  sqlLiteral,
  typedSql,
} from "#db/sql.ts";
import { groupToMap, requiredMapValue, unique } from "#fp";
import { withoutKey } from "#shared/fp-records.ts";

/** Shared ordering for an attendee's booking rows so grouped reads are
 * deterministic: date, then listing id. */
const BOOKING_ROWS_ORDER = sql`listingAttendee.start_at, listingAttendee.listing_id`;

/** PII-free booking rows for a token-resolved attendee. */
export type AttendeeBookingRows = {
  id: number;
  created: string;
  status_id: number | null;
  total_value: number;
  bookings: PreviousBookingLine[];
};

/** The only booking-line fields the Previous bookings panel needs. */
type PreviousBookingLine = Pick<
  ListingAttendeeRow,
  "checked_in" | "listing_id" | "quantity"
> & {
  listing_name: string;
};

type RowWithAttendee<Row> = Row & { attendee_id: number };

const bookingRowWithoutAttendee: (
  row: RowWithAttendee<TokenBookingRow>,
) => TokenBookingRow = withoutKey("attendee_id");

/** Net ticket income (sales + tax corrections) across all active lines of one
 * attendee. Summing per attendee avoids repeating per-row sibling splits just
 * to add them back together for Previous bookings. */
const attendeeTotalValueSql = sql`COALESCE((
  SELECT SUM(
    CASE
      WHEN leg.source_type = 'attendee' AND leg.source_id = CAST(attendee.id AS TEXT) AND leg.dest_type = 'revenue' THEN leg.amount
      WHEN leg.dest_type = 'attendee' AND leg.dest_id = CAST(attendee.id AS TEXT) AND leg.source_type = 'revenue' THEN -leg.amount
      ELSE 0
    END
  )
  FROM transfers AS leg
  WHERE (
    (leg.kind = 'sale' AND leg.source_type = 'attendee' AND leg.source_id = CAST(attendee.id AS TEXT) AND leg.dest_type = 'revenue')
    OR (leg.kind = 'tax_sale' AND (
      (leg.source_type = 'attendee' AND leg.source_id = CAST(attendee.id AS TEXT) AND leg.dest_type = 'revenue')
      OR (leg.dest_type = 'attendee' AND leg.dest_id = CAST(attendee.id AS TEXT) AND leg.source_type = 'revenue')
    ))
  )
  AND EXISTS (
    SELECT 1 FROM listing_attendees AS activeLine
    WHERE activeLine.attendee_id = attendee.id
      AND activeLine.quantity > 0
      AND CAST(activeLine.listing_id AS TEXT) = CASE WHEN leg.source_type = 'revenue' THEN leg.source_id ELSE leg.dest_id END
      AND (
        (leg.kind = 'sale' AND leg.event_group = activeLine.ledger_event_group)
        OR (leg.kind = 'tax_sale' AND leg.event_group IN (
          SELECT assessment.event_group FROM booking_tax_assessments AS assessment
          WHERE assessment.booking_group = activeLine.ledger_event_group
        ))
      )
  )
), 0) AS total_value`;

const previousBookingLineWithoutAttendee = (
  row: RowWithAttendee<PreviousBookingLine>,
): PreviousBookingLine => ({
  checked_in: row.checked_in,
  listing_id: row.listing_id,
  listing_name: row.listing_name,
  quantity: row.quantity,
});

const tokenIndexesFor = (tokens: string[]): BlindIndex[] =>
  tokens.map(hmacHashSync);

const IS_ATTENDEE_KIND = sql`attendee.kind = ${sqlLiteral(ATTENDEE_KIND)}`;

const notificationColumns = sqlCommas([
  sql`attendee.email_pending`,
  sql`attendee.webhooks_pending`,
]);

const ATTENDEE_SCAN_COLUMNS = sqlCommas([
  ...ATTENDEE_IDENTITY_COLUMNS,
  remainingBalanceFromLedger(ATTENDEE_ROW.id),
  notificationColumns,
]);

type MergeCustomer = Pick<
  AttendeeWithBookings,
  "id" | "pii_blob" | "email_pending" | "webhooks_pending"
> & { email_owed: number };

/** A merge needs the contact and badges, not the balance or the scan data. */
export const mergeCustomerPart = (token: string) => {
  const read = typedSql<RowsStatement<MergeCustomer>>(
    sql`SELECT attendee.id, attendee.pii_blob, ${notificationColumns}, ${emailOwedColumn()}
        FROM attendees AS attendee
        WHERE attendee.ticket_token_index = ${hmacHashSync(token)} AND ${IS_ATTENDEE_KIND}`,
  );
  return projectPart(primaryPageRows(read), ([row]) => row ?? null);
};

type AttendeeScanRow = Omit<AttendeeWithBookings, "bookings" | "ticket_token">;

/** Both reads use the same scope. An attendee with no lines still has a record. */
const ordersBy = async <Key>(
  scope: SqlStatement,
  keyOf: (row: AttendeeScanRow) => Key,
): Promise<Map<Key, AttendeeWithBookings>> => {
  const where = sql`WHERE ${scope} AND ${IS_ATTENDEE_KIND}`;
  const [customers, lines] = await readBatch([
    typedSql<RowsStatement<AttendeeScanRow>>(
      sql`SELECT ${ATTENDEE_SCAN_COLUMNS} FROM attendees AS attendee ${where}`,
    ),
    typedSql<RowsStatement<RowWithAttendee<TokenBookingRow>>>(
      sql`SELECT listingAttendee.attendee_id,
            ${listingAttendeeRowColumnsFrom("listingAttendee")},
            ${emailOwedColumn(sql`listingAttendee.listing_id`)}
          FROM attendees AS attendee
          JOIN listing_attendees AS listingAttendee ON listingAttendee.attendee_id = attendee.id
          ${where} ORDER BY ${BOOKING_ROWS_ORDER}`,
    ),
  ]);
  const bookings = groupToMap(
    (row: RowWithAttendee<TokenBookingRow>) => row.attendee_id,
    bookingRowWithoutAttendee,
  )(lines);
  return new Map(
    customers.map((row) => [
      keyOf(row),
      { ...row, bookings: bookings.get(row.id) ?? [], ticket_token: "" },
    ]),
  );
};

/** Keep missing tokens and repeats in their original positions. */
export const getAttendeesByTokens = async (
  tokens: string[],
): Promise<(AttendeeWithBookings | null)[]> => {
  if (!tokens.length) return [];
  const indexes = tokenIndexesFor(tokens);
  const orders = await ordersBy(
    sql`attendee.ticket_token_index IN (${sqlList(unique(indexes))})`,
    (row) => row.ticket_token_index,
  );
  return indexes.map((index) => orders.get(index) ?? null);
};

/** Manual check-in uses the authorised customer ids, not a ticket credential. */
export const getAttendeesByIdsWithBookings = (ids: number[]) =>
  ordersBy(sql`attendee.id IN (${sqlList(ids)})`, (row) => row.id);

type OrderHeader = Omit<AttendeeBookingRows, "bookings"> & {
  past_order_count: number;
  past_order_value: number;
};

/** The unary + on kind keeps the query on the unique ticket index. One JSON
 * parameter holds the indexes even when a contact has thousands of orders. */
const liveOrdersFor = (tokens: string[]) => sql`
  FROM attendees AS attendee
  WHERE attendee.ticket_token_index IN (
    SELECT value FROM json_each(${JSON.stringify(tokenIndexesFor(tokens))})
  ) AND +attendee.kind = ${sqlLiteral(ATTENDEE_KIND)}
    AND EXISTS (
      SELECT 1 FROM listing_attendees AS line
      WHERE line.attendee_id = attendee.id AND line.quantity > 0
    )`;

const NEWEST_ORDERS = sql`ORDER BY created DESC, id DESC LIMIT 100`;

/** Count and value all live orders. Read lines only for the newest orders. */
export const getAttendeeBookingRowsByTokens = async (tokens: string[]) => {
  if (tokens.length === 0) {
    return { orders: [], pastOrderCount: 0, pastOrderValue: 0 };
  }
  const liveOrders = liveOrdersFor(tokens);
  const [headers, lines] = await readBatch([
    typedSql<RowsStatement<OrderHeader>>(
      sql`WITH matched AS MATERIALIZED (
            SELECT attendee.id, attendee.created, attendee.status_id, ${attendeeTotalValueSql}
            ${liveOrders}
          )
          SELECT id, created, status_id, total_value,
                 COUNT(*) OVER () AS past_order_count,
                 SUM(total_value) OVER () AS past_order_value
            FROM matched ${NEWEST_ORDERS}`,
    ),
    typedSql<RowsStatement<RowWithAttendee<PreviousBookingLine>>>(
      BOOKED_LISTING_NAME.decoded(
        sql`SELECT listingAttendee.attendee_id, listingAttendee.listing_id,
                   listingAttendee.quantity, listingAttendee.checked_in,
                   ${BOOKED_LISTING_NAME.list}
              FROM listing_attendees AS listingAttendee
              JOIN listings AS listing ON listing.id = listingAttendee.listing_id
             WHERE listingAttendee.attendee_id IN (
               SELECT attendee.id ${liveOrders} ${NEWEST_ORDERS}
             ) AND listingAttendee.quantity > 0
             ORDER BY ${BOOKING_ROWS_ORDER}`,
      ),
    ),
  ]);
  const bookingsByAttendee = groupToMap(
    (row: RowWithAttendee<PreviousBookingLine>) => row.attendee_id,
    previousBookingLineWithoutAttendee,
  )(lines);
  return {
    orders: headers.map(({ id, created, status_id, total_value }) => ({
      bookings: requiredMapValue(bookingsByAttendee, id),
      created,
      id,
      status_id,
      total_value: Number(total_value),
    })),
    pastOrderCount: Number(headers[0]?.past_order_count ?? 0),
    pastOrderValue: Number(headers[0]?.past_order_value ?? 0),
  };
};
