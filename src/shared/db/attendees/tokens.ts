/**
 * Ticket-token lookups for attendees.
 */

import { hmacHash } from "#crypto/hashing.ts";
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
  type AttendeeIdentityRow,
  remainingBalanceFromLedger,
} from "#db/attendees/select.ts";
import { queryAll } from "#db/client.ts";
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
import { groupToMap, map, unique } from "#fp";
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
  "listing_id" | "quantity"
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
  listing_id: row.listing_id,
  listing_name: row.listing_name,
  quantity: row.quantity,
});

type TokenIndexedRow = { ticket_token_index: BlindIndex };

const tokenIndexesFor = (tokens: string[]): Promise<BlindIndex[]> =>
  Promise.all(map((token: string) => hmacHash(token))(tokens));

const resultsInTokenOrder = <Result>(
  tokens: string[],
  uniqueTokens: string[],
  tokenIndexes: BlindIndex[],
  byTokenIndex: Map<string, Result>,
): (Result | null)[] => {
  const tokenToResult = new Map(
    uniqueTokens.map((token, index) => [
      token,
      byTokenIndex.get(tokenIndexes[index]!) ?? null,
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
  const uniqueTokens = unique(tokens);
  const tokenIndexes = await tokenIndexesFor(uniqueTokens);
  const { attendeeRows, bookingsByAttendee } = await load(tokenIndexes);
  if (attendeeRows.length === 0) return tokens.map(() => null);
  return resultsInTokenOrder(
    tokens,
    uniqueTokens,
    tokenIndexes,
    tokenResultMap(attendeeRows, bookingsByAttendee, build),
  );
};

const IS_ATTENDEE_KIND = sql`attendee.kind = ${sqlLiteral(ATTENDEE_KIND)}`;

/** The attendee columns a scan needs: identity, the token index its ticket
 * resolves by, the PII blob for the name, and the ledger balance. The
 * pending-notification flags ride along with the email badge's read-time
 * rule, so the merge preview's badges resolve like every other read. */
const ATTENDEE_SCAN_COLUMNS = sqlCommas([
  ...ATTENDEE_IDENTITY_COLUMNS,
  remainingBalanceFromLedger(ATTENDEE_ROW.id),
  sql`attendee.email_pending`,
  sql`attendee.webhooks_pending`,
  emailOwedColumn(),
]);

type AttendeeScanRow = AttendeeIdentityRow & {
  remaining_balance: number;
  email_pending: number;
  webhooks_pending: number;
  email_owed: number;
};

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

/**
 * Look up attendees by plaintext tokens for the Previous bookings table in one
 * batched round trip (attendees + joined booking lines with listing names).
 *
 * The unary `+` on `attendee.kind` prevents SQLite from choosing the low-
 * selectivity `idx_attendees_kind` index over the unique
 * `idx_attendees_ticket_token_index` lookup. This deliberately does not select
 * `pii_blob`: the panel needs only attendee ids, created dates, statuses,
 * total value, and real booking rows.
 */
export const getAttendeeBookingRowsByTokens = (
  tokens: string[],
): Promise<(AttendeeBookingRows | null)[]> => {
  type AttendeeRow = Omit<AttendeeBookingRows, "bookings"> & TokenIndexedRow;
  return resolveByTokens<AttendeeRow, PreviousBookingLine, AttendeeBookingRows>(
    tokens,
    async (tokenIndexes) => {
      const tokenMatch = sql`attendee.ticket_token_index IN (${sqlList(tokenIndexes)}) AND +attendee.kind = ${sqlLiteral(ATTENDEE_KIND)}`;
      const [attendeeRows, lineRows] = await readBatch([
        typedSql<RowsStatement<AttendeeRow>>(
          sql`SELECT attendee.id, attendee.created, attendee.ticket_token_index,
                     attendee.status_id, ${attendeeTotalValueSql}
               FROM attendees AS attendee
              WHERE ${tokenMatch}`,
        ),
        typedSql<RowsStatement<RowWithAttendee<PreviousBookingLine>>>(
          BOOKED_LISTING_NAME.decoded(
            sql`SELECT listingAttendee.attendee_id, listingAttendee.listing_id,
                       listingAttendee.quantity, ${BOOKED_LISTING_NAME.list}
                 FROM listing_attendees AS listingAttendee
                 INNER JOIN attendees AS attendee
                   ON attendee.id = listingAttendee.attendee_id
                 INNER JOIN listings AS listing
                   ON listing.id = listingAttendee.listing_id
                WHERE ${tokenMatch} AND listingAttendee.quantity > 0
                ORDER BY ${BOOKING_ROWS_ORDER}`,
          ),
        ),
      ]);
      const bookingsByAttendee = groupToMap(
        (row: RowWithAttendee<PreviousBookingLine>) => row.attendee_id,
        previousBookingLineWithoutAttendee,
      )(lineRows);
      return { attendeeRows, bookingsByAttendee };
    },
    (row, bookings) => ({
      bookings,
      created: row.created,
      id: row.id,
      status_id: row.status_id,
      total_value: Number(row.total_value),
    }),
  );
};
