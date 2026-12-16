// effects: pure
/**
 * The cart read preflight's SQL: whether a whole cart's demand fits right now.
 * It reuses the write predicate's counting subqueries from `#db/capacity.ts`,
 * so the read-time preflight and the write-time guard can never count
 * capacity differently. The public checkout books every dated line on one
 * date and filters zero quantities before the preflight. Multi-date carts
 * and zero-quantity lines reach these clauses only from an operator's
 * hand-built creation or edit.
 *
 * One clause per listing and per group, the bucket's per-day demands as a
 * VALUES table — far under SQLite's expression-depth limit at 12 x 90 days.
 */

import { expandDailyRange } from "#db/attendees/capacity/range.ts";
import type { ListingCapacityRow } from "#db/attendees/capacity/types.ts";
import {
  buildGroupCountSql,
  buildListingCountSql,
  type CountingDayRange,
  dateToRange,
} from "#db/capacity.ts";
import { valued } from "#db/select/expression.ts";

import {
  type SqlStatement,
  sql,
  sqlCommas,
  sqlJoin,
  sqlLiteral,
  sqlName,
} from "#db/sql.ts";
import { groupToMap, sumByKey, sumOf } from "#fp";
import { countsPerDate } from "#shared/capacity-rules.ts";
import { mapMapValues } from "#shared/fp-records.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";

/** One listing's or one group's cart demand. `perDay` holds the dated demand
 * on per-date counting listings, keyed by day. `everyDay` holds demand that
 * occupies the cap on every date too — lines on date-less-cap listings, whose
 * running total every statement counts. `undatedOnly` holds date-less lines
 * on per-date listings, which no dated statement of the write can ever see:
 * only the undated clause counts them. `throughLastUndated` snapshots the
 * cumulative quantity at the bucket's last date-less line. Later dated lines
 * raise total quantity, but no undated statement runs after that point. */
export type CapacityBucket = {
  everyDay: number;
  perDay: Map<string, number>;
  undatedOnly: number;
  throughLastUndated: number;
};

/** One cart's whole demand, listing buckets beside group buckets. */
export type CartDemand = {
  groupDemand: Map<number, CapacityBucket>;
  listingDemand: Map<number, CapacityBucket>;
};

/** One cart line carrying its listing and group facts for demand folding. */
export type CartDemandLine = {
  date?: string | null | undefined;
  durationDays?: number | undefined;
  groupIds: readonly number[];
  listingId: number;
  listingType: ListingCapacityRow["listingType"];
  quantity: number;
};

const sumQuantity = sumOf((line: CartDemandLine) => line.quantity);

const isUndatedLine = (line: CartDemandLine): boolean =>
  !countsPerDate(line.listingType) || !line.date;

/** Fold one key's positive-quantity cart lines into a single capacity bucket. */
const buildBucket = (lines: readonly CartDemandLine[]): CapacityBucket => {
  const everyDay = sumQuantity(
    lines.filter((line) => !countsPerDate(line.listingType)),
  );
  const undatedOnly = sumQuantity(
    lines.filter((line) => countsPerDate(line.listingType) && !line.date),
  );
  const lastUndatedIndex = lines.findLastIndex(isUndatedLine);
  const throughLastUndated = sumQuantity(lines.slice(0, lastUndatedIndex + 1));
  const perDay = sumByKey(
    (entry: { day: string; quantity: number }) => entry.day,
    (entry) => entry.quantity,
  )(
    lines.flatMap((line) => {
      if (!countsPerDate(line.listingType) || !line.date) return [];
      return expandDailyRange(
        parseDateStringOrThrow(line.date, "a stored booking date"),
        line.durationDays ?? 1,
      ).map((day) => ({ day, quantity: line.quantity }));
    }),
  );
  return { everyDay, perDay, throughLastUndated, undatedOnly };
};

const bucketsByKey = (
  entries: readonly { key: number; line: CartDemandLine }[],
): Map<number, CapacityBucket> =>
  mapMapValues(
    groupToMap(
      (entry: { key: number; line: CartDemandLine }) => entry.key,
      (entry) => entry.line,
    )(entries),
    buildBucket,
  );

/** Fold cart lines into listing and group demand buckets. Zero-quantity lines
 * demand nothing and add no bucket. Dated lines on per-date listings occupy
 * their days. Every other line raises the running total and pins the snapshot
 * at the bucket's last date-less line. */
export const buildCartDemand = (
  lines: readonly CartDemandLine[],
): CartDemand => {
  const positive = lines.filter((line) => line.quantity > 0);
  return {
    groupDemand: bucketsByKey(
      positive.flatMap((line) => line.groupIds.map((key) => ({ key, line }))),
    ),
    listingDemand: bucketsByKey(
      positive.map((line) => ({ key: line.listingId, line })),
    ),
  };
};

const hasUndatedDemand = (bucket: CapacityBucket): boolean =>
  bucket.everyDay > 0 || bucket.undatedOnly > 0;

/** The bucket's per-day rows as VALUES tuples of (start_at, end_at, qty). The
 * demand quantity stays a literal: it is a non-negative cart total, never
 * user-typed text. */
const dayDemandRows = (bucket: CapacityBucket): SqlStatement =>
  sqlCommas(
    [...bucket.perDay].map(([day, qty]) => {
      const { endAt, startAt } = dateToRange(day);
      return sql`(${startAt}, ${endAt}, ${sqlLiteral(qty)})`;
    }),
  );

const DAY_RANGE: CountingDayRange = {
  end: valued(sqlName("dayDemand.column2")),
  start: valued(sqlName("dayDemand.column1")),
};

/** The per-kind cap rule: whether an overflow against a cap is a refusal. */
type Violation = (overflow: SqlStatement, cap: SqlStatement) => SqlStatement;

/** Refuse when any single day's occupancy plus that day's cart demand, on
 * top of the demand every date carries, breaks the cap. `violation` is the
 * per-kind cap rule. A listing refuses on a NULL cap (inactive listing), and
 * a group passes an uncapped cap of 0 (`max_attendees > 0`). */
const perDayClause = (
  capSql: SqlStatement,
  countSql: SqlStatement,
  violation: Violation,
  bucket: CapacityBucket,
): SqlStatement =>
  sql`NOT EXISTS (
    SELECT 1
      FROM (VALUES ${dayDemandRows(bucket)}) AS dayDemand
     WHERE ${violation(
       sql`(${countSql}) + dayDemand.column3 + ${sqlLiteral(bucket.everyDay)}`,
       capSql,
     )}
  )`;

/** The cap a bucket is counted against, read from the table that holds it. A
 * listing carries a cap only while it is active, so the filter is part of the
 * subquery. */
const capSqlFor =
  (table: "listings" | "groups", activeFilter: SqlStatement) =>
  (id: number): SqlStatement =>
    sql`(SELECT max_attendees FROM ${sqlName(
      table,
    )} WHERE id = ${id}${activeFilter})`;

const listingCapSql = capSqlFor("listings", sql` AND active = 1`);

const groupCapSql = capSqlFor("groups", sql``);

const perDayClauseOf =
  (
    capSql: (id: number) => SqlStatement,
    countSql: (id: number) => SqlStatement,
    violation: Violation,
  ) =>
  (id: number, bucket: CapacityBucket): SqlStatement =>
    perDayClause(capSql(id), countSql(id), violation, bucket);

const listingPerDayClause = perDayClauseOf(
  listingCapSql,
  (id) =>
    buildListingCountSql({
      dayRange: DAY_RANGE,
      excludeAttendeeId: null,
      listingId: id,
    }),
  (overflow, cap) => sql`${cap} IS NULL OR ${overflow} > ${cap}`,
);

const groupPerDayClause = perDayClauseOf(
  groupCapSql,
  (id) => buildGroupCountSql(DAY_RANGE, null, id),
  (overflow, cap) => sql`${cap} > 0 AND ${overflow} > ${cap}`,
);

const LISTING_UNDATED = (id: number, bucket: CapacityBucket): SqlStatement =>
  undatedClause(
    buildListingCountSql({
      dayRange: null,
      excludeAttendeeId: null,
      listingId: id,
    }),
    listingCapSql(id),
    bucket,
  );

const GROUP_UNDATED = (id: number, bucket: CapacityBucket): SqlStatement =>
  sql`(${groupCapSql(id)} = 0 OR ${undatedClause(
    buildGroupCountSql(null, null, id),
    groupCapSql(id),
    bucket,
  )})`;

/** The undated clause for a bucket whose cart carries date-less demand:
 * `running total + the demand its last date-less line saw <= cap`. */
const undatedClause = (
  countSql: SqlStatement,
  capSql: SqlStatement,
  bucket: CapacityBucket,
): SqlStatement =>
  sql`(${countSql}) + ${sqlLiteral(bucket.throughLastUndated)} <= ${capSql}`;

const demandClauses = (
  demand: Map<number, CapacityBucket>,
  perDay: typeof listingPerDayClause,
  undated: typeof LISTING_UNDATED,
): SqlStatement[] =>
  [...demand].flatMap(([id, bucket]) => {
    if (bucket.perDay.size === 0 && !hasUndatedDemand(bucket)) return [];
    const clauses = bucket.perDay.size > 0 ? [perDay(id, bucket)] : [];
    if (!hasUndatedDemand(bucket)) return clauses;
    return [...clauses, undated(id, bucket)];
  });

/** A 1/0 expression: does this cart demand fit right now? */
const fitExpression = (demand: CartDemand): SqlStatement => {
  const clauses = [
    ...demandClauses(
      demand.listingDemand,
      listingPerDayClause,
      LISTING_UNDATED,
    ),
    ...demandClauses(demand.groupDemand, groupPerDayClause, GROUP_UNDATED),
  ];
  return clauses.length === 0 ? sql`1` : sql`(${sqlJoin(clauses, sql` AND `)})`;
};

/** One SELECT returning `fits` (1/0): does this cart demand fit right now?
 * The checkout preflight asks once for the whole cart. A refusal diagnosis
 * asks write-order prefixes this way, one statement per sampled prefix in
 * one snapshot batch. Equal values share one slot, so listings booking the
 * same dates bind each day range once and the statement stays under SQLite's
 * variable-number cap. */
export const buildCartCapacitySql = (demand: CartDemand): SqlStatement =>
  sql`SELECT ${fitExpression(demand)} AS fits`;
