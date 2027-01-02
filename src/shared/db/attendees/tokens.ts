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
import {
  combinePageParts,
  knownPart,
  type PagePart,
  pageRows,
  primaryPageRows,
  projectPageRows,
  projectPart,
  readPage,
  readPart,
} from "#db/fill-together.ts";
import { listingThankYouPart } from "#db/listings/catalog.ts";
import { listingReadsNeedPrimary } from "#db/listings/records.ts";
import { readBatch } from "#db/read.ts";
import {
  among,
  and,
  desc,
  equal,
  greaterThan,
  or,
  valued,
  when,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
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
import { withoutKey } from "#shared/fp/records.ts";
import { resolveListingDate } from "#shared/listings/defaults.ts";
import { requireValue } from "#shared/required-value.ts";
import { ATTENDEE_KIND } from "./kind.ts";
import { emailOwedColumn } from "./notification-flags.ts";
import { BOOKED_LISTING_NAME } from "./page-read.ts";
import { listingAttendeeRowColumnsFrom } from "./queries.ts";
import {
  ATTENDEE_IDENTITY_COLUMNS,
  ATTENDEE_ROW,
  bookingPricePaid,
  IS_ATTENDEE_KIND,
  remainingBalanceFromLedger,
} from "./select.ts";
import { customerBookings } from "./ticket-lines.ts";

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
  "id" | "pii_blob" | "status_id" | "email_pending" | "webhooks_pending"
> & { email_owed: number };

/** A merge needs the contact, status, and badges, not the balance or the scan data. */
export const mergeCustomerPart = (token: string) => {
  const read = typedSql<RowsStatement<MergeCustomer>>(
    sql`SELECT attendee.id, attendee.pii_blob, attendee.status_id, ${notificationColumns}, ${emailOwedColumn()}
        FROM attendees AS attendee
        WHERE attendee.ticket_token_index = ${hmacHashSync(token)} AND ${IS_ATTENDEE_KIND}`,
  );
  return projectPart(primaryPageRows(read), ([row]) => row ?? null);
};

type AttendeeScanRow = Omit<AttendeeWithBookings, "bookings" | "ticket_token">;

/** Both reads use the same scope. An attendee with no lines still has a record. */
const ordersByPart = <Key>(
  scope: SqlStatement,
  keyOf: (row: AttendeeScanRow) => Key,
): PagePart<Map<Key, AttendeeWithBookings>> => {
  const where = sql`WHERE ${scope} AND ${IS_ATTENDEE_KIND}`;
  return combinePageParts(
    {
      customers: pageRows(
        typedSql<RowsStatement<AttendeeScanRow>>(
          sql`SELECT ${ATTENDEE_SCAN_COLUMNS} FROM attendees AS attendee ${where}`,
        ),
      ),
      lines: pageRows(
        typedSql<RowsStatement<RowWithAttendee<TokenBookingRow>>>(
          sql`SELECT listingAttendee.attendee_id,
                ${listingAttendeeRowColumnsFrom("listingAttendee")},
                ${emailOwedColumn(sql`listingAttendee.listing_id`)}
              FROM attendees AS attendee
              JOIN listing_attendees AS listingAttendee ON listingAttendee.attendee_id = attendee.id
              ${where} ORDER BY ${BOOKING_ROWS_ORDER}`,
        ),
      ),
    },
    ({ customers, lines }) => {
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
    },
  );
};

/** Keep missing tokens and repeats in their original positions. */
export const attendeesByTokensPart = (
  tokens: string[],
): PagePart<(AttendeeWithBookings | null)[]> => {
  if (!tokens.length) return knownPart([]);
  const indexes = tokenIndexesFor(tokens);
  return projectPart(
    ordersByPart(
      sql`attendee.ticket_token_index IN (${sqlList(unique(indexes))})`,
      (row) => row.ticket_token_index,
    ),
    (orders) => indexes.map((index) => orders.get(index) ?? null),
  );
};

export const getAttendeesByTokens = (
  tokens: string[],
): Promise<(AttendeeWithBookings | null)[]> =>
  readPart(attendeesByTokensPart(tokens));

/** A refunded ticket still has a page. A capacity hold or a zero line does not. */
const ticketLines = (indexes: readonly BlindIndex[]) =>
  customerBookings().where((line) => [
    greaterThan(line.quantity, 0),
    among(line.attendee.ticketTokenIndex, indexes),
  ]);

const lineIdValues = (
  lines: ReturnType<typeof ticketLines>,
  key: "attendeeId" | "listingId" | "packageGroupId",
) => lines.values((line) => line[key]);

/** Same-batch subqueries for every positive-quantity ticket line of `tokens`. */
export const tokenTicketQueries = (tokens: string[]) => {
  const lines = ticketLines(unique(tokenIndexesFor(tokens)));
  const packageLines = lines.where((line) =>
    greaterThan(line.packageGroupId, 0),
  );
  return {
    attendeeIds: lineIdValues(lines, "attendeeId"),
    ledgerEventGroups: lines.values((line) => line.ledgerEventGroup),
    listingIds: lineIdValues(lines, "listingId"),
    packageGroupIds: lineIdValues(packageLines, "packageGroupId"),
  };
};

const listedTickets = (token: string) =>
  ticketLines([hmacHashSync(token)]).join(
    "bookedListing",
    tables.listings,
    (line) => equal(line.bookedListing.id, line.listingId),
  );

export const hasTicketForToken = (token: string) =>
  readPart(
    projectPageRows(
      listedTickets(token).limit(1).pick("id"),
      (rows) => rows.length > 0,
      listingReadsNeedPrimary,
    ),
  );

const packageLines = (lines: ReturnType<typeof ticketLines>) =>
  lines.leftJoin("packageGroup", tables.groups, (line) =>
    and(
      equal(line.packageGroup.id, line.packageGroupId),
      equal(line.packageGroup.isPackage, 1),
    ),
  );

/** A pass covers the whole token. Put any package first so it vetoes the
 * pass even when a standalone ticket has an earlier date. */
const walletLineId = (token: string) =>
  packageLines(listedTickets(token))
    .orderBy((line) => [desc(line.packageGroup.id), BOOKING_ROWS_ORDER])
    .limit(1)
    .scalar((line) =>
      when<number | null>([[equal(line.packageGroup.id, null), line.id]], null),
    );

/** Only the chosen line needs a price and the listing details. */
export const getWalletTicketOrNull = (token: string) => {
  const id = walletLineId(token);
  const ticket = from(tables.listing_attendees, { listing: {} })
    .as("passLine")
    .where((line) => equal(line.id, id))
    .select((line) => ({
      date: line.listing.date,
      listingType: line.listing.listingType,
      location: line.listing.location,
      name: line.listing.name,
      pricePaid: bookingPricePaid(line),
      quantity: line.quantity,
      startAt: line.startAt,
    }));
  return readPart(
    projectPageRows(
      ticket,
      ([row]) => (row ? resolveListingDate(row) : null),
      listingReadsNeedPrimary,
    ),
  );
};

/** Count all paths before the privacy check. A hidden second listing must
 * still prevent a redirect. A standalone path can name the same listing. */
const singleNamedListing = (lines: ReturnType<typeof ticketLines>) =>
  packageLines(lines).aggregate((line) => {
    const named = or(
      equal(line.packageGroupId, 0),
      equal(line.packageGroup.hidePackageListings, 0),
    );
    return valued<number | null>(
      sql`CASE WHEN MIN(${line.listingId}) = MAX(${line.listingId})
           AND MAX(${named}) THEN MIN(${line.listingId}) END`,
    );
  });

export type ConfirmationPage = "paid" | "reserved";

export type TicketConfirmation = {
  verifiedTokens: string[];
  thankYouUrl: string;
};

/** Only the paid page uses the redirect. Both pages keep the URL token order. */
export const ticketConfirmation = async (
  tokens: string[],
  page: ConfirmationPage,
): Promise<TicketConfirmation> => {
  if (!tokens.length) return { thankYouUrl: "", verifiedTokens: [] };
  const indexes = tokenIndexesFor(tokens);
  const lines = ticketLines(indexes);
  const { confirmed, thankYouUrl } = await readPage({
    confirmed: pageRows(
      lines
        .groupBy((line) => [line.attendee.ticketTokenIndex])
        .select((line) => ({ tokenIndex: line.attendee.ticketTokenIndex })),
    ),
    thankYouUrl:
      page === "paid"
        ? listingThankYouPart(singleNamedListing(lines))
        : knownPart(""),
  });
  const valid = new Set(confirmed.map((row) => row.tokenIndex));
  return {
    thankYouUrl,
    verifiedTokens: tokens.filter((_, i) =>
      valid.has(requireValue(indexes[i], "Missing ticket index")),
    ),
  };
};

/** Manual check-in uses the authorised customer ids, not a ticket credential. */
export const getAttendeesByIdsWithBookings = (ids: number[]) =>
  readPart(
    ordersByPart(sql`attendee.id IN (${sqlList(ids)})`, (row) => row.id),
  );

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
