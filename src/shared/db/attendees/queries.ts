/**
 * Read queries for attendees and their per-listing bookings.
 */

import { ledgerLegs, saleLeg } from "#accounting/projection-sql.ts";
import { hmacHash, hmacHashSync } from "#crypto/hashing.ts";
import type { OwnerKeyEncrypted } from "#crypto/sealed.ts";
import {
  type ListingAttendeeRow,
  SUBSCRIPTION_PLAN_COLUMNS,
} from "#db/attendee-types.ts";
import {
  knownPart,
  type PagePart,
  pageExists,
  pageRows,
  primaryPageRows,
  projectPageRows,
  projectPart,
  readPart,
} from "#db/fill-together.ts";
import { columnFrom } from "#db/query.ts";
import { readExists } from "#db/read.ts";
import { records } from "#db/record-table.ts";
import {
  desc,
  greaterThan,
  hasIdsToRead,
  type IdFilter,
  type ValuesStatement,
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
import { fieldById, unique } from "#fp";
import type { AttendeeSort } from "#shared/attendees/list-controls.ts";
import { CRYPTO_CONCURRENCY, mapConcurrent } from "#shared/concurrency.ts";
import { groupToMapForKeys } from "#shared/fp/records.ts";
import type { PagedRows } from "#shared/paged-read.ts";
import type { Attendee } from "#types";
import { ATTENDEE_KIND } from "./kind.ts";
import { decryptAttendeeFields, decryptPiiBlob } from "./pii.ts";
import { attendeeIdOfToken, sealedContactsOf } from "./reads.ts";
import {
  ATTENDEE_FIELDS,
  type AttendeeField,
  type AttendeeKindFilter,
  type AttendeeRowFor,
  type AttendeeWhere,
  attendeeBatchStatement,
  bookingRow,
  type GetAttendeesQuery,
  getAttendees,
  IS_ATTENDEE_KIND,
  pricePaidFromLedger,
  refundedFromLedger,
  refundedRowOf,
} from "./select.ts";

/**
 * Columns for a `ListingAttendeeRow` read straight from one `listing_attendees`
 * source. The source name feeds correlated ledger subqueries. A caller can
 * pass the table name or a query alias without the `sibling` subquery
 * shadowing bare column names.
 */
export const listingAttendeeRowColumnsFrom = (
  sourceName: string,
): SqlStatement => {
  const column = columnFrom(sourceName);
  const row = bookingRow(sourceName);
  return sqlCommas([
    column("listing_id"),
    column("start_at"),
    column("end_at"),
    column("quantity"),
    column("checked_in"),
    refundedFromLedger(refundedRowOf(row)),
    pricePaidFromLedger(row),
    column("ledger_event_group"),
    column("attachment_downloads"),
    column("order_token"),
    column("parent_listing_id"),
    column("package_group_id"),
    ...SUBSCRIPTION_PLAN_COLUMNS.map(column),
  ]);
};

export const LISTING_ATTENDEE_ROW_COLS =
  listingAttendeeRowColumnsFrom("listing_attendees");

const mergeBookingsStatement = <Row>(
  select: SqlStatement,
  where: SqlStatement,
) =>
  typedSql<RowsStatement<Row>>(
    sql`SELECT ${select} FROM listing_attendees WHERE ${where}
        ORDER BY start_at, listing_id`,
  );

export const mergeBookingsByIdsPart = (
  attendeeIds: readonly [number, ...number[]],
): PagePart<Map<number, ListingAttendeeRow[]>> =>
  projectPart(
    primaryPageRows(
      mergeBookingsStatement<ListingAttendeeRow & { attendee_id: number }>(
        sql`attendee_id, ${LISTING_ATTENDEE_ROW_COLS}`,
        sql`attendee_id IN (${sqlList(attendeeIds)})`,
      ),
    ),
    groupToMapForKeys(
      attendeeIds,
      (row) => row.attendee_id,
      ({ attendee_id: _attendeeId, ...booking }) => booking,
    ),
  );

/** A token-addressed source's bookings, so the first page batch can name it. */
export const mergeBookingsByTokenPart = (token: string) =>
  primaryPageRows(
    mergeBookingsStatement<ListingAttendeeRow>(
      LISTING_ATTENDEE_ROW_COLS,
      sql`attendee_id = (SELECT attendee.id FROM attendees AS attendee
        WHERE attendee.ticket_token_index = ${hmacHashSync(token)} AND ${IS_ATTENDEE_KIND})`,
    ),
  );

/**
 * The fields the browsing tables (the dashboard's newest attendees and the
 * admin attendees browser) actually display: `refunded` drives the status
 * badge, and `checked_in`/`quantity`/`date` are already core columns. Neither
 * table shows `price_paid` or `remaining_balance`, so these reads skip those
 * subqueries entirely.
 */
export const BROWSING_FIELDS = ["refunded"] as const;

/** A browsing-table attendee row — every core column plus `refunded`, but none
 * of the expensive money projections. */
export type BrowsingAttendee = AttendeeRowFor<"refunded">;

/** Load attendee rows carrying the standard {@link ATTENDEE_FIELDS} set (PII
 * still encrypted — decrypt before display). Callers vary only in join, order,
 * and where, so the field set is declared in exactly one place. */
export const loadAttendeeRows = (
  query: Omit<GetAttendeesQuery<(typeof ATTENDEE_FIELDS)[number]>, "fields">,
): Promise<Attendee[]> => getAttendees({ ...query, fields: ATTENDEE_FIELDS });

/**
 * One attendee's raw booking rows (real lines only — quantity > 0). Returns
 * every line the attendee holds, whatever its kind, because one site serves
 * the whole buyer. A per-member notification resend must not treat a single
 * member row as the complete purchase.
 */
export const getAttendeeBookingRowsRaw = (
  attendeeId: number,
): Promise<Attendee[]> =>
  loadAttendeeRows({
    // No kind filter: the attendee id already pins one attendee, and its rows
    // are returned whatever their kind.
    order: "listing_asc",
    owedScope: "booking",
    where: {
      attendeeIds: [attendeeId],
      kind: "attendee-or-servicing",
      realLinesOnly: true,
    },
  });

/**
 * Get the newest attendees across all listings without decrypting PII.
 * Used for the admin dashboard to show recent registrations.
 *
 * The limit counts ATTENDEES, not booking lines. The inner subquery picks
 * the newest `limit` ids via the AUTOINCREMENT index without sorting the
 * whole table. The outer LEFT JOIN returns every booking line for those
 * attendees, so grouped dashboard rows carry each attendee's full listings.
 */
export const newestAttendeesPart = (limit: number) =>
  pageRows(
    attendeeBatchStatement({
      fields: BROWSING_FIELDS,
      join: "left",
      order: "id_desc",
      where: {
        attendeeIdsSubquery: sql`SELECT newest.id FROM attendees AS newest
           WHERE newest.kind = ${sqlLiteral(ATTENDEE_KIND)}
           ORDER BY newest.id DESC LIMIT ${limit}`,
      },
    }),
  );

/**
 * Attendees per page in the admin attendees browser. Fixed here so the
 * page size is never derived from the request — callers choose only the page.
 */
export const ATTENDEES_PAGE_SIZE = 100;

/**
 * Collapse the one-extra-attendee overread into `hasNext`, dropping the extra
 * attendee's lines. Rows arrive grouped by attendee id (the outer ORDER BY),
 * so the extra attendee is exactly the last distinct id.
 */
const trimAttendeePage = <Row extends { id: number }>(
  rows: Row[],
): PagedRows<Row> => {
  const ids = unique(rows.map((row) => row.id));
  if (ids.length <= ATTENDEES_PAGE_SIZE) return { hasNext: false, rows };
  const extraId = ids[ids.length - 1];
  return { hasNext: true, rows: rows.filter((row) => row.id !== extraId) };
};

/** The people with a line on the listings, or on any listing when
 * `listingIds` is null, as SQL text after `FROM`. A page of people selects
 * `pageAttendee.id` from it. `lineMark` bounds the lines to those already
 * present when a snapshot captured it, so lines created after the snapshot
 * do not join. */
export const peopleWithLinesOn = (
  listingIds: readonly number[] | null,
  lineMark: number | null = null,
  listingIdsSubquery?: ValuesStatement<number>,
): SqlStatement =>
  sql`attendees AS pageAttendee
    JOIN listing_attendees AS pageLine ON pageLine.attendee_id = pageAttendee.id
    WHERE pageAttendee.kind = ${sqlLiteral(ATTENDEE_KIND)}${
      listingIds
        ? sql` AND pageLine.listing_id IN (${sqlList(listingIds)})`
        : sql``
    }${
      listingIdsSubquery
        ? sql` AND pageLine.listing_id IN (${listingIdsSubquery})`
        : sql``
    }${lineMark === null ? sql`` : sql` AND pageLine.id <= ${lineMark}`}`;

/**
 * Pagination counts ATTENDEES, not booking lines, so a grouped attendee row
 * carries their complete listings list and never splits across a page boundary.
 * `listingIds` decides WHICH attendees match, and the returned rows still cover
 * all of a matched attendee's listings.
 *
 * An order by id works because AUTOINCREMENT ids are unique and always rise.
 * Each page is therefore deterministic. One extra attendee reports `hasNext`
 * without a second count query. PII stays encrypted, so decrypt with
 * decryptAttendees first.
 */
const narrowListingWhere = (
  listingIds: number[] | null,
  listingIdsSubquery: ValuesStatement<number> | undefined,
): AttendeeWhere => ({
  ...(listingIds === null ? {} : { listingIds }),
  ...(listingIdsSubquery === undefined ? {} : { listingIdsSubquery }),
});

type AttendeesPageQuery<F extends AttendeeField> = {
  fields: readonly F[];
  listingIds: number[] | null;
  listingIdsSubquery?: ValuesStatement<number> | undefined;
  narrowToListingFilter?: boolean | undefined;
  sort: AttendeeSort;
  page: number;
};

export const attendeesPagePart = <F extends AttendeeField>({
  fields,
  listingIds,
  listingIdsSubquery,
  narrowToListingFilter = false,
  sort,
  page,
}: AttendeesPageQuery<F>): PagePart<PagedRows<AttendeeRowFor<F>>> => {
  // An empty filter set matches nothing — for example a type with no listings yet.
  if (listingIds?.length === 0) return knownPart({ hasNext: false, rows: [] });
  const oldestFirst = sort === "oldest";
  const limit = ATTENDEES_PAGE_SIZE + 1;
  const offset = page * ATTENDEES_PAGE_SIZE;
  const statement = attendeeBatchStatement({
    fields,
    order: oldestFirst ? "id_asc" : "id_desc",
    where: {
      ...(narrowToListingFilter
        ? narrowListingWhere(listingIds, listingIdsSubquery)
        : {}),
      attendeeIdsSubquery: sql`SELECT pageAttendee.id
           FROM ${peopleWithLinesOn(listingIds, null, listingIdsSubquery)}
           GROUP BY pageAttendee.id
           ORDER BY pageAttendee.id ${oldestFirst ? sql`ASC` : sql`DESC`}
           LIMIT ${limit} OFFSET ${offset}`,
    },
  });
  return projectPageRows(statement, trimAttendeePage);
};

export const getAttendeesPage = async <F extends AttendeeField>(
  args: AttendeesPageQuery<F>,
): Promise<PagedRows<AttendeeRowFor<F>>> => readPart(attendeesPagePart(args));

/** A question about the booking rows of an attendee on some listings. */
type LineTest<Listings> = (
  attendeeId: number,
  listings: Listings,
) => Promise<boolean>;

/** The booking rows of an attendee on one listing, or on one of several. */
const linesOf = (attendeeId: number, listings: number | number[]) =>
  from(tables.listing_attendees).where({
    attendeeId,
    listingId: listings,
  });

/** True when the attendee holds a real (quantity > 0) line on this exact
 * listing, excluding no-quantity sentinels and sibling rows. */
export const activeBookingLineExistsPart = (
  attendeeId: number,
  listingId: number,
): PagePart<boolean> =>
  pageExists(
    linesOf(attendeeId, listingId)
      .where((line) => greaterThan(line.quantity, 0))
      .probe(),
  );

export const hasActiveBookingLine: LineTest<number> = (attendeeId, listingId) =>
  readPart(activeBookingLineExistsPart(attendeeId, listingId));

export type FirstBooking = {
  readonly active: boolean;
  readonly listingId: number;
};

/** The first real booking, or a no-quantity placeholder when no real one
 * remains. The returned row itself proves whether the action has a live
 * booking. Callers do not need a second existence query. */
export const firstBookingPart = (attendeeId: number) => {
  const first = from(tables.listing_attendees, { listing: {} })
    .where({ attendeeId })
    .orderBy((line) => [
      desc(greaterThan(line.quantity, 0)),
      line.startAt,
      line.listingId,
    ])
    .limit(1)
    .pick("listingId", "quantity");
  return projectPageRows(first, ([line]): FirstBooking | null =>
    line ? { active: line.quantity > 0, listingId: line.listingId } : null,
  );
};

export const getFirstBooking = (attendeeId: number) =>
  readPart(firstBookingPart(attendeeId));

/**
 * True when any of the listings has a paid line for this attendee — a gross
 * `sale` leg in the row's ledger_event_group. A sale leg amount is always > 0,
 * so its existence means a non-zero projected price_paid. A refund keeps the
 * gross leg, so a refunded line still reads as paid. One query checks all IDs
 * against the live ledger instead of trusting the edit form's submitted key. A
 * stale or missing key can miss an existing row, so querying the ledger stops
 * a paid line from turning into a fresh quantity-0 row. Callers pass a
 * non-empty list.
 */
export const hasPaidLine: LineTest<number[]> = (attendeeId, listingIds) =>
  readExists(
    linesOf(attendeeId, listingIds).where((line) =>
      ledgerLegs()
        .where(saleLeg(line.attendeeId, line.listingId, line.ledgerEventGroup))
        .exists(),
    ),
  );

/**
 * Get an attendee by ID without decrypting PII.
 * Used for payment callbacks and webhooks where decryption is not needed.
 * Returns the attendee with encrypted fields (id, listing_id, quantity are plaintext).
 *
 * The read omits owedScope, so it keeps the default attendee-wide rule:
 * email_owed asks about every booking the attendee holds. That matches the
 * merge target and the attendee page. getAttendeeBookingRowsRaw and
 * attendeesByIdsPart opt in with `booking` for one row per booking.
 */
export const rawAttendeePart = (id: number) => {
  const rows = attendeeBatchStatement({
    fields: ATTENDEE_FIELDS,
    join: "left",
    where: { attendeeIds: [id] },
  });
  return projectPageRows(
    typedSql<RowsStatement<Attendee>>(sql`${rows} LIMIT 1`),
    ([row]) => row ?? null,
  );
};

export const getAttendeeRaw = (id: number) => readPart(rawAttendeePart(id));

/**
 * Get an attendee by its plaintext ticket token, or null. Ticket tokens are
 * unique, so this matches at most one attendee. Backs the admin API create's
 * idempotent retry: the attendee under the retried token is returned as it
 * reads now.
 */
export const getAttendeeRawByToken = async (
  token: string,
): Promise<Attendee | null> => {
  const tokenIndex = await hmacHash(token);
  return (
    (
      await loadAttendeeRows({
        join: "left",
        where: {
          attendeeIdsSubquery: attendeeIdOfToken(tokenIndex),
        },
      })
    )[0] ?? null
  );
};

/**
 * Get attendees by ID without decrypting PII, one row per (attendee, booking).
 * Used by the agent run sheet, which already knows the attendee ids it needs
 * and only reads each attendee's contact fields. Pass `kind` when the run sheet
 * must also include servicing attendees. The default is regular attendees only.
 * Returns an empty array for no ids. Decrypt with decryptAttendees before
 * display.
 */
export const attendeesByIdsPart = (ids: number[], kind?: AttendeeKindFilter) =>
  pageRows<Attendee>(
    ids.length
      ? attendeeBatchStatement({
          fields: ATTENDEE_FIELDS,
          join: "left",
          owedScope: "booking",
          where: { attendeeIds: ids, ...(kind === undefined ? {} : { kind }) },
        })
      : null,
  );

type StoredContact = { id: number; piiBlob: OwnerKeyEncrypted | "" };

/** Only an in-memory attendee can have an empty blob. */
export const openStoredContact = (
  piiBlob: StoredContact["piiBlob"],
  privateKey: CryptoKey,
) => decryptPiiBlob(piiBlob as OwnerKeyEncrypted, privateKey);

export const attendeeNames = async (
  rows: StoredContact[],
  privateKey: CryptoKey,
): Promise<Map<number, string>> =>
  new Map(
    await mapConcurrent(
      CRYPTO_CONCURRENCY,
      async ({ id, piiBlob }: StoredContact) =>
        [id, (await openStoredContact(piiBlob, privateKey)).name] as const,
    )(rows),
  );

const contactPart =
  <Ids extends IdFilter, Row extends StoredContact, Value>(
    select: (ids: Ids) => RowsStatement<Row>,
    project: (names: Map<number, string>, rows: Row[]) => Value,
  ) =>
  (ids: Ids, key: () => Promise<CryptoKey>) =>
    projectPageRows(hasIdsToRead(ids) ? select(ids) : null, async (rows) => {
      const names = rows.length
        ? await attendeeNames(rows, await key())
        : new Map<number, string>();
      return project(names, rows);
    });

export const attendeeNamesPart = contactPart(
  sealedContactsOf,
  (names) => names,
);

/** The name and the link target must come from the same row. */
export const attendeeLinksPart = contactPart(
  (ids: IdFilter) => records.attendees.byId(ids).pick("id", "kind", "piiBlob"),
  (names, rows) => ({ kinds: fieldById("kind")(rows), names }),
);

/**
 * Get an attendee by ID (decrypted)
 * Requires private key for decryption - only available to authenticated sessions
 */
export const getAttendeeOrNull = async (
  id: number,
  privateKey: CryptoKey,
): Promise<Attendee | null> => {
  const row = await getAttendeeRaw(id);
  return row ? decryptAttendeeFields(row, privateKey) : null;
};
