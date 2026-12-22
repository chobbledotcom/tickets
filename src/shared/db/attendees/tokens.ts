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
import { queryAll } from "#db/client.ts";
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

type BookingRowWithAttendee = TokenBookingRow & { attendee_id: number };
type RowWithAttendee<Row> = Row & { attendee_id: number };

const bookingRowWithoutAttendee: (
  row: BookingRowWithAttendee,
) => TokenBookingRow = withoutKey("attendee_id");

/** Load the booking lines for a set of attendees, grouped by attendee id.
 * Callers vary only in which columns they read, any extra join, and any
 * extra WHERE clause. Each row is mapped once the `attendee_id` grouping
 * key is stripped. */
const bookingLinesByAttendeeIds = async <
  Row extends { attendee_id: number },
  Result,
>(
  attendeeIds: number[],
  columns: SqlStatement,
  joins: SqlStatement,
  extraWhere: SqlStatement,
  toResult: (row: Row) => Result,
): Promise<Map<number, Result[]>> => {
  const rows = await queryAll<Row>(
    sql`SELECT listingAttendee.attendee_id, ${columns}
     FROM listing_attendees AS listingAttendee${joins}
     WHERE listingAttendee.attendee_id IN (${sqlList(attendeeIds)})${extraWhere}
     ORDER BY ${BOOKING_ROWS_ORDER}`,
  );

  return groupToMap((row: Row) => row.attendee_id, toResult)(rows);
};

const bookingRowsByAttendeeIds = (
  attendeeIds: number[],
): Promise<Map<number, TokenBookingRow[]>> =>
  bookingLinesByAttendeeIds<BookingRowWithAttendee, TokenBookingRow>(
    attendeeIds,
    sql`${listingAttendeeRowColumnsFrom("listingAttendee")}, ${emailOwedColumn(sql`listingAttendee.listing_id`)}`,
    // The owed rule reads the attendee's flag through the same alias the
    // attendee scan uses, so the projection matches the one emailOwedColumn
    // emits everywhere else.
    sql` JOIN attendees AS attendee ON attendee.id = listingAttendee.attendee_id`,
    sql``,
    bookingRowWithoutAttendee,
  );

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

type TokenIndexedRow = { ticket_token_index: BlindIndex };

const tokenIndexesFor = (tokens: string[]): BlindIndex[] =>
  tokens.map(hmacHashSync);

const resultsInTokenOrder = <Result>(
  tokens: string[],
  tokenPairs: readonly [string, BlindIndex][],
  byTokenIndex: Map<string, Result>,
): (Result | null)[] => {
  const tokenToResult = new Map(
    tokenPairs.map(([token, tokenIndex]) => [
      token,
      byTokenIndex.get(tokenIndex) ?? null,
    ]),
  );
  return tokens.map((token) => tokenToResult.get(token) ?? null);
};

type TokenResultRow = { id: number } & TokenIndexedRow;

/** Turns one attendee row plus its booking lines into a caller's result shape. */
type BuildTokenResult<Row, Booking, Result> = (
  row: Row,
  bookings: Booking[],
) => Result;

/** Turn attendee rows plus their booking lines into results keyed by a row
 * value (a token index, or the attendee id itself). */
const resultsByRowKey = <Row extends { id: number }, Booking, Result, Key>(
  rows: Row[],
  keyOf: (row: Row) => Key,
  bookingsByAttendee: Map<number, Booking[]>,
  build: (row: Row, bookings: Booking[]) => Result,
): Map<Key, Result> =>
  new Map(
    rows.map((row) => [
      keyOf(row),
      build(row, bookingsByAttendee.get(row.id) ?? []),
    ]),
  );

const tokenResultMap = <Row extends TokenResultRow, Booking, Result>(
  rows: Row[],
  bookingsByAttendee: Map<number, Booking[]>,
  build: BuildTokenResult<Row, Booking, Result>,
): Map<string, Result> =>
  resultsByRowKey(
    rows,
    (row) => row.ticket_token_index,
    bookingsByAttendee,
    build,
  );

const resolveByTokens = async <Row extends TokenResultRow, Booking, Result>(
  tokens: string[],
  load: (tokenIndexes: BlindIndex[]) => Promise<{
    attendeeRows: Row[];
    bookingsByAttendee: Map<number, Booking[]>;
  }>,
  build: BuildTokenResult<Row, Booking, Result>,
): Promise<(Result | null)[]> => {
  if (tokens.length === 0) return [];
  const tokenPairs = unique(tokens).map((token): [string, BlindIndex] => [
    token,
    hmacHashSync(token),
  ]);
  const { attendeeRows, bookingsByAttendee } = await load(
    tokenPairs.map(([, index]) => index),
  );
  if (attendeeRows.length === 0) return tokens.map(() => null);
  return resultsInTokenOrder(
    tokens,
    tokenPairs,
    tokenResultMap(attendeeRows, bookingsByAttendee, build),
  );
};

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

/** Assemble one attendee's full booking view from its row and lines. */
const attendeeWithBookingsBuild = (
  row: AttendeeScanRow,
  bookings: TokenBookingRow[],
): AttendeeWithBookings => ({ ...row, bookings, ticket_token: "" });

/**
 * Look up attendees by plaintext tokens, returning full booking data.
 * Two queries: attendees by token index, then all listing_attendees for those attendees.
 * Returns results in the same order as input tokens. Bookings sorted by
 * start_at then listing_id for deterministic ordering.
 */
export const getAttendeesByTokens = (
  tokens: string[],
): Promise<(AttendeeWithBookings | null)[]> =>
  resolveByTokens<AttendeeScanRow, TokenBookingRow, AttendeeWithBookings>(
    tokens,
    async (tokenIndexes) => {
      const attendeeRows = await queryAll<AttendeeScanRow>(
        sql`SELECT ${ATTENDEE_SCAN_COLUMNS}
         FROM attendees AS attendee
         WHERE attendee.ticket_token_index IN (${sqlList(tokenIndexes)}) AND ${IS_ATTENDEE_KIND}`,
      );
      if (attendeeRows.length === 0) {
        return { attendeeRows, bookingsByAttendee: new Map() };
      }
      const bookingsByAttendee = await bookingRowsByAttendeeIds(
        attendeeRows.map((row) => row.id),
      );
      return { attendeeRows, bookingsByAttendee };
    },
    attendeeWithBookingsBuild,
  );

/**
 * Look up one attendee by internal id with the same full booking data the
 * token lookup returns. Backs scope-checked manual check-in picks, which
 * must never carry the ticket credential itself.
 */
export const getAttendeesByIdsWithBookings = async (
  ids: number[],
): Promise<Map<number, AttendeeWithBookings>> => {
  // The only caller looks up exactly one id. An empty list is a caller bug
  // and fails loudly in SQL rather than answering an empty map.
  const rows = await queryAll<AttendeeScanRow>(
    sql`SELECT ${ATTENDEE_SCAN_COLUMNS}
     FROM attendees AS attendee
     WHERE attendee.id IN (${sqlList(ids)}) AND ${IS_ATTENDEE_KIND}`,
  );
  const bookingsByAttendee = await bookingRowsByAttendeeIds(
    rows.map((row) => row.id),
  );
  return resultsByRowKey(
    rows,
    (row) => row.id,
    bookingsByAttendee,
    attendeeWithBookingsBuild,
  );
};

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
