/** Listing reads batched with attendee data and daily attendee queries. */

import type { ResultSet } from "@libsql/client";
import { rosterBookedLines } from "#db/attendees/booked-lines.ts";
import {
  BROWSING_FIELDS,
  type BrowsingAttendee,
  peopleWithLinesOn,
} from "#db/attendees/queries.ts";
import {
  ATTENDEE_FIELDS,
  type AttendeeField,
  type AttendeeOrder,
  type AttendeeWhere,
  attendeeBatchStatement,
} from "#db/attendees/select.ts";
import { dateToRange } from "#db/capacity.ts";
import { queryBatch, resultRows } from "#db/client.ts";
import {
  combinePageParts,
  knownPart,
  pageRows,
  projectPageRows,
  readPart,
} from "#db/fill-together.ts";
import { readRows } from "#db/read.ts";
import type { ValuesStatement } from "#db/select/expression.ts";
import {
  type RowsStatement,
  type SqlStatement,
  sql,
  typedSql,
} from "#db/sql.ts";
import { flatMap, sortStrings, unique } from "#fp";
import { coveredDays } from "#shared/dates.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";
import type { Attendee, ListingWithCount } from "#types";
import { decryptListingWithCount, listingWithCountPart } from "./records.ts";
import { type ListingRecordRow, listingReader } from "./select.ts";

const withBatchListing = async <T>(
  listingResult: ResultSet,
  build: (listing: ListingWithCount) => T,
): Promise<T | null> => {
  const listingRow = resultRows<ListingRecordRow>(listingResult)[0];
  if (!listingRow) return null;
  return build(await decryptListingWithCount(listingRow));
};

/** The listing half of these one-round-trip batch reads. */
const oneListing = (id: number): SqlStatement =>
  listingReader.statement({ where: { ids: [id] } });

export type ListingWithAttendees = {
  attendeesRaw: Attendee[];
};

/** All roster lines, or one attendee's lines on this listing. */
const listingAttendeesStatement = (listingId: number, attendeeId?: number) =>
  attendeeBatchStatement({
    fields: ATTENDEE_FIELDS,
    owedScope: "booking",
    ...(attendeeId === undefined
      ? { order: "created_desc", where: { listingIds: [listingId] } }
      : {
          join: "left",
          where: { attendeeIds: [attendeeId], listingIds: [listingId] },
        }),
  });

/** The filtered roster still needs each customer's complete order for warnings. */
export const rosterCustomerParts = (listingId: number) => ({
  orders: pageRows(rosterBookedLines(listingId)),
  raw: pageRows(listingAttendeesStatement(listingId)),
});

/** One listing and all its attendee rows, for a shared page batch. */
export const listingWithAttendeesRawPart = (id: number) =>
  combinePageParts(
    {
      attendeesRaw: pageRows(listingAttendeesStatement(id)),
      listing: listingWithCountPart(id),
    },
    ({ attendeesRaw, listing }) => (listing ? { attendeesRaw, listing } : null),
  );

/** Read one listing and a matching attendee batch in one round-trip. */
const queryListingAttendeeBatch = (listingId: number, attendeeId?: number) =>
  queryBatch([
    oneListing(listingId),
    listingAttendeesStatement(listingId, attendeeId),
  ]);

/** Read all attendee rows for one listing, or null when the listing is gone. */
export const getListingWithAttendeesRaw = async (
  id: number,
): Promise<ListingWithAttendees | null> => {
  const roster = await readPart(listingWithAttendeesRawPart(id));
  return roster ? { attendeesRaw: roster.attendeesRaw } : null;
};

type OccupiedRange = { start_at: string; end_at: string };

const occupiedRanges = typedSql<RowsStatement<OccupiedRange>>(
  sql`SELECT DISTINCT listingAttendee.start_at, listingAttendee.end_at
     FROM listing_attendees AS listingAttendee
     INNER JOIN listings AS listing ON listingAttendee.listing_id = listing.id
     WHERE listing.listing_type = 'daily'
       AND listingAttendee.start_at IS NOT NULL
       AND listingAttendee.end_at IS NOT NULL
       AND listingAttendee.quantity > 0`,
);
/** Every occupied date across daily listing bookings. */
export const dailyAttendeeDatesPart = () =>
  projectPageRows(occupiedRanges, (rows) => {
    const dates = flatMap((row: OccupiedRange) =>
      coveredDays(row.start_at.slice(0, 10), row.end_at.slice(0, 10)),
    )(rows);
    return sortStrings(unique(dates));
  });

/** Booking rows with the chosen fields, in the given order — newest-first
 * unless the caller names another. The daily-range, the listing-filtered,
 * and the door roster reads share the shape. */
const bookingScopedStatement =
  <F extends AttendeeField>(fields: readonly F[]) =>
  (where: AttendeeWhere, order: AttendeeOrder = "created_desc") =>
    attendeeBatchStatement({ fields, order, owedScope: "booking", where });

const bookingAttendees = bookingScopedStatement(ATTENDEE_FIELDS);

const dailyAttendeesWhere = (date: string): AttendeeWhere => {
  const { startAt, endAt } = dateToRange(date);
  return {
    dailyRange: { after: startAt, before: endAt },
    kind: "attendee-or-servicing",
    realLinesOnly: true,
  };
};

const attendeeColumnQuery = (
  selection: SqlStatement,
  where: AttendeeWhere,
): ValuesStatement<number> =>
  typedSql<ValuesStatement<number>>(
    sql`SELECT ${selection}
          FROM (${attendeeBatchStatement({ fields: [], where })}) AS matchingAttendee`,
  );

/** Read daily-listing attendees whose booking overlaps one date. */
export const dailyAttendeesPart = (date: string) =>
  pageRows(bookingAttendees(dailyAttendeesWhere(date)));

export const dailyAttendeeQuery = (
  date: string,
  kind: "id" | "listingId",
): ValuesStatement<number> =>
  attendeeColumnQuery(
    kind === "id"
      ? sql`matchingAttendee.id`
      : sql`DISTINCT matchingAttendee.listing_id`,
    dailyAttendeesWhere(date),
  );

type ListingAttendeeKindScope = "attendees" | "attendees-and-servicing";

type ListingAttendeeFilter = {
  activeOnly?: boolean;
  kindScope?: ListingAttendeeKindScope;
};

const listingAttendeeFilter = (
  filter: boolean | ListingAttendeeFilter,
): Required<ListingAttendeeFilter> =>
  typeof filter === "boolean"
    ? { activeOnly: filter, kindScope: "attendees" }
    : {
        activeOnly: filter.activeOnly ?? false,
        kindScope: filter.kindScope ?? "attendees",
      };

const attendeeKindFilter = (
  kindScope: ListingAttendeeKindScope,
): "attendee" | "attendee-or-servicing" =>
  kindScope === "attendees-and-servicing"
    ? "attendee-or-servicing"
    : "attendee";

const listingAttendeesWhere = (
  listingIds: number[],
  filter: boolean | ListingAttendeeFilter,
): AttendeeWhere => {
  const { activeOnly, kindScope } = listingAttendeeFilter(filter);
  return {
    kind: attendeeKindFilter(kindScope),
    listingIds,
    realLinesOnly: activeOnly,
  };
};

/** Read raw attendees attached to any requested listing. */
export const attendeesByListingIdsPart = (
  listingIds: number[],
  filter: boolean | ListingAttendeeFilter = false,
  order: AttendeeOrder = "created_desc",
) => {
  if (listingIds.length === 0) return knownPart<Attendee[]>([]);
  return pageRows(
    bookingAttendees(listingAttendeesWhere(listingIds, filter), order),
  );
};

export const listingAttendeeIdsQuery = (
  listingIds: number[],
  filter: boolean | ListingAttendeeFilter = false,
): ValuesStatement<number> =>
  listingIds.length === 0
    ? typedSql<ValuesStatement<number>>(sql`SELECT NULL WHERE 0`)
    : attendeeColumnQuery(
        sql`matchingAttendee.id`,
        listingAttendeesWhere(listingIds, filter),
      );

export const getAttendeesByListingIds = (
  ...args: Parameters<typeof attendeesByListingIdsPart>
): Promise<Attendee[]> => readPart(attendeesByListingIdsPart(...args));

/** The door roster's booking rows on the listings: every core column plus
 * `refunded`. A name search and a digest lookup read no money projection,
 * so the read leaves them out. The rows come in booking order, the order a
 * scan groups a person's lines by, so the roster names the listing a scan
 * lands on. */
export const getRosterAttendeesByListingIds = (
  listingIds: number[],
): Promise<BrowsingAttendee[]> =>
  listingIds.length === 0
    ? Promise.resolve([])
    : readRows(
        bookingScopedStatement(BROWSING_FIELDS)(
          { kind: "attendee", listingIds },
          "start_then_listing",
        ),
      );

/** One page of the people who hold lines on some listings, in attendee id
 * order. Each person brings every line they hold on those listings, so a
 * page never splits one booking. */
type ListingAttendeesPage = {
  attendees: Attendee[];
  /** The line-id watermark this page read under: lines created after the
   * first page captured it never join. */
  lineMark: number;
  /** The last attendee id on this page, or null on the last page. */
  nextAfter: number | null;
  /** How many people this page holds. */
  people: number;
  /** How many people the listings hold in all, under the same watermark. */
  total: number;
};

/** Read one page of the people who hold lines on the listings, after the
 * attendee id `afterId`, bounded by the line-id watermark `lineMark`. One
 * more id than the page holds tells whether a next page exists. A null
 * `lineMark` is the first page: this read captures the watermark and
 * returns it, so the cursor can carry it to every later page. */
export const getAttendeesPageByListingIds = async (
  listingIds: number[],
  afterId: number,
  pageSize: number,
  order: AttendeeOrder,
  lineMark: number | null,
): Promise<ListingAttendeesPage> => {
  if (listingIds.length === 0) {
    return { attendees: [], lineMark: 0, nextAfter: null, people: 0, total: 0 };
  }
  // The first page is unbounded: it captures the watermark the cursor then
  // carries, so every page of one download reads the same membership. A
  // later page reads the mark again only to keep one batch shape.
  const [idResult, totalResult, markResult] = await queryBatch([
    sql`SELECT pageAttendee.id AS id FROM ${peopleWithLinesOn(
      listingIds,
      lineMark,
    )}
      AND pageAttendee.id > ${afterId}
      GROUP BY pageAttendee.id
      ORDER BY pageAttendee.id ASC
      LIMIT ${pageSize + 1}`,
    sql`SELECT COUNT(DISTINCT pageAttendee.id) AS total
      FROM ${peopleWithLinesOn(listingIds, lineMark)}`,
    sql`SELECT MAX(pageLine.id) AS mark FROM listing_attendees AS pageLine`,
  ]);
  // An empty line table has no mark, and no line can join under zero.
  const captured =
    lineMark ??
    firstOf(
      resultRows<{ mark: number | null }>(markResult),
      "Max line id query returned no row",
    )[0].mark ??
    0;
  const ids = resultRows<{ id: number }>(idResult).map((row) => row.id);
  const pageIds = ids.slice(0, pageSize);
  const [{ total }] = firstOf(
    resultRows<{ total: number }>(totalResult),
    "Distinct attendee count query returned no row",
  );
  const attendees =
    pageIds.length === 0
      ? []
      : await readRows(
          bookingAttendees(
            { attendeeIds: pageIds, kind: "attendee", listingIds },
            order,
          ),
        );
  return {
    attendees,
    lineMark: captured,
    nextAfter:
      ids.length > pageSize
        ? requireValue(pageIds.at(-1), "Full page had no last attendee id")
        : null,
    people: pageIds.length,
    total,
  };
};

export type ListingWithAttendeeRaw = {
  /** Every row the (person, listing) pair holds. Several can share the pair
   * (two parents, two dates), so a caller that wants one line picks the
   * first. A booking-wide caller sums them. */
  attendeeRows: Attendee[];
  listing: ListingWithCount;
};

/** Read one listing and the attendee's booking rows on it in one round-trip.
 * The attendee half is every line for THIS listing. A person booked on
 * several listings has lines per listing. The listing-scoped routes act on
 * the ones the address names, never on whichever line a scan reaches first.
 * A person with no booking on the listing reads as no rows. */
export const getListingWithAttendeeRaw = async (
  listingId: number,
  attendeeId: number,
): Promise<ListingWithAttendeeRaw | null> => {
  const [listingResult, attendeesResult] = await queryListingAttendeeBatch(
    listingId,
    attendeeId,
  );
  return withBatchListing(listingResult, (listing) => ({
    attendeeRows: resultRows<Attendee>(attendeesResult),
    listing,
  }));
};
