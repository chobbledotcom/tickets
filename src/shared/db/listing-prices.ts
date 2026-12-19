/**
 * One row per (listing, pricing *dimension*, key within it).
 *
 *  - `("base", "")` mirrors the hot-path `listings.unit_price` column —
 *    `listing-price-sync.ts` keeps it in step.
 *  - `("group", "<groupId>")` is what a member charges per unit inside that
 *    package, whatever the span. A member with no override has no row.
 *  - `("start_day", "friday")` is reserved for weekday pricing. The shape
 *    admits it with no schema change, and nothing writes it yet.
 */

import * as v from "valibot";
import { execute, queryAll, type TxScope } from "#db/client.ts";
import { projectPageRows } from "#db/fill-together.ts";
import { requireTouchingRelationshipsTx } from "#db/listing-relationship-validation.ts";
import {
  dayPricesFromRows,
  PRICE_TYPE_DAY_COUNT,
  PRICE_TYPE_GROUP,
  PRICE_TYPE_GROUP_DAY,
} from "#db/price-types.ts";
import {
  among,
  and,
  type Expr,
  equal,
  literal,
  or,
  wholeCondition,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import {
  type RowsStatement,
  type SqlStatement,
  sql,
  sqlList,
  typedSql,
} from "#db/sql.ts";
import { deleteFrom, insertingAll, type NewValues } from "#db/write.ts";
import { mapNotNullish, requiredMapValue } from "#fp";
import { foldGroupedForKeys, loadByUniqueIds } from "#shared/fp-records.ts";
import { groupToNestedMap } from "#shared/nested-map.ts";
import type { PackageMemberInput } from "#shared/records/group-fields.ts";
import { requireValue } from "#shared/required-value.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import { type DayPrices, parseDayPrices } from "#types";

/** The `price_id` composition for one (package group, day count) override. The
 * trailing `/` keeps LIKE prefixes exact: group 1's `1/%` can never match group
 * 12's `12/3`. */
const groupDayPriceId = (groupId: number, dayCount: number | string): string =>
  `${groupId}/${dayCount}`;

/** One member's per-day overrides as written by the group save. */
export type GroupDayPriceInput = Pick<
  PackageMemberInput,
  "dayPrices" | "listingId"
>;

/** One managed price row. */
type PriceRow = NewValues<"listing_prices">;

/** The delete that clears one managed dimension's rows for one listing — the
 * head of every delete-then-insert replace this module writes. */
const priceDimensionDelete =
  (priceType: string) =>
  (listingId: number): SqlStatement =>
    deleteFrom(tables.listing_prices).where({
      listingId,
      priceType,
    });

/** A SINGLE multi-row INSERT for managed price rows, or empty when none exist.
 * Full-replace dimensions (`day_count`, `group`, `group_day`) pair a delete
 * with this insert for at most two statements. Write paths run inside an
 * interactive transaction, where per-row inserts trip the round-trip guard. */
const multiInsertPriceStatements = (
  rows: readonly PriceRow[],
): SqlStatement[] => insertingAll(tables.listing_prices, rows);

/** The price id matches a LIKE pattern. */
const priceIdLike = (
  price: Node<"listing_prices">,
  pattern: string,
): Expr<boolean> => wholeCondition(sql`${price.priceId} LIKE ${pattern}`);

const dayPriceRows = (
  listingId: number,
  dayPrices: DayPrices | undefined,
  priceType: typeof PRICE_TYPE_DAY_COUNT | typeof PRICE_TYPE_GROUP_DAY,
  priceIdOf: (days: string) => string,
): PriceRow[] =>
  Object.entries(parseDayPrices(dayPrices || {})).map(
    ([days, price]): PriceRow => ({
      listingId,
      priceId: priceIdOf(days),
      priceType,
      unitPrice: price,
    }),
  );

/** Delete-then-insert statements to replace a package group's `group_day` rows.
 * A full replace per group stops removed members from leaving stale overrides.
 * Entries normalise through {@link parseDayPrices} and insert in one statement
 * (see {@link multiInsertPriceStatements}). */
export const groupDayPriceStatements = (
  groupId: number,
  members: readonly GroupDayPriceInput[],
): SqlStatement[] => {
  const rows = members.flatMap((member) =>
    dayPriceRows(
      member.listingId,
      member.dayPrices,
      PRICE_TYPE_GROUP_DAY,
      (days) => groupDayPriceId(groupId, days),
    ),
  );
  return [
    deleteFrom(tables.listing_prices).where((stored) => [
      equal(stored.priceType, PRICE_TYPE_GROUP_DAY),
      priceIdLike(stored, groupDayPriceId(groupId, "%")),
    ]),
    ...multiInsertPriceStatements(rows),
  ];
};

/** One member's flat package override applied by the group save. `price` is the
 * per-unit minor override. `null` or absent means no override, so no row is
 * written and the member uses its own price. */
export type GroupFlatPriceInput = Pick<PackageMemberInput, "listingId"> &
  Partial<Pick<PackageMemberInput, "price">>;

/** Delete-then-insert statements to replace a package group's flat `group` rows
 * keyed by group id in `price_id`. Full replace stops removed members from
 * keeping stale overrides. Only members with a non-null `price` (including `0`)
 * get a row. All other members are absent. */
export const groupFlatPriceStatements = (
  groupId: number,
  members: readonly GroupFlatPriceInput[],
): SqlStatement[] => {
  const rows = mapNotNullish((member: GroupFlatPriceInput): PriceRow | null =>
    member.price === null || member.price === undefined
      ? null
      : {
          listingId: member.listingId,
          priceId: String(groupId),
          priceType: PRICE_TYPE_GROUP,
          unitPrice: member.price,
        },
  )(members);
  return [
    deleteFrom(tables.listing_prices).where({
      priceId: String(groupId),
      priceType: PRICE_TYPE_GROUP,
    }),
    ...multiInsertPriceStatements(rows),
  ];
};

/** Drop flat `group` and per-day `group_day` overrides for each (listing, group)
 * pair. Unticking a listing removes its `group_listings` row while price rows
 * stay in `listing_prices`. Deleting them stops a later re-add from restoring
 * stale overrides. Listing diffs pass one listing and many groups. Group
 * removals pass one group and many listings. One statement stays inside the
 * round-trip guard. Returns `null` when either set is empty. */
export const removeGroupPricesStatement = (
  listingIds: readonly number[],
  groupIds: readonly number[],
): SqlStatement | null => {
  if (groupIds.length === 0 || listingIds.length === 0) return null;
  const idText = groupIds.map(String);
  return deleteFrom(tables.listing_prices).where((price) => [
    among(price.listingId, listingIds),
    or(
      and(
        equal(price.priceType, literal(PRICE_TYPE_GROUP)),
        among(price.priceId, idText),
      ),
      and(
        equal(price.priceType, literal(PRICE_TYPE_GROUP_DAY)),
        // Each group's group_day price_ids are "<groupId>/<n>". The trailing
        // "/" keeps the LIKE exact: group 1's "1/%" never matches "12/3".
        or(...groupIds.map((id) => priceIdLike(price, `${id}/%`))),
      ),
    ),
  ]);
};

/** A raw day-price row as selected from `listing_prices`. */
type DayPriceRow = {
  listing_id: number;
  price_id: string;
  unit_price: number;
};

const parseGroupDayPriceId = (
  priceId: string,
): { dayCount: number; groupId: number } => {
  const [groupText, dayText] = priceId.split("/");
  return {
    dayCount: requireValue(
      parsePositiveInt(
        requireValue(dayText, `Invalid group day-price id: ${priceId}`),
      ),
      `Invalid group day-price day count: ${priceId}`,
    ),
    groupId: requireValue(
      parsePositiveInt(
        requireValue(groupText, `Invalid group day-price id: ${priceId}`),
      ),
      `Invalid group day-price group id: ${priceId}`,
    ),
  };
};

/** Fold `group_day` rows into a map of listing id to day-count prices, deriving
 * each row's day count from its `"<groupId>/<n>"` price_id. */
const foldGroupDayRows = groupToNestedMap(
  (row: DayPriceRow) => row.listing_id,
  (row) =>
    [parseGroupDayPriceId(row.price_id).dayCount, row.unit_price] as const,
);

/** One package group's per-day member overrides, or empty when none exist. The
 * membership JOIN hides leftover rows from removed members until the next
 * package save clears them. Listing edits delete only `group_listings`, so
 * re-adding a removed member must start with no overrides. */
export const getGroupDayPrices = async (
  groupId: number,
): Promise<Map<number, Map<number, number>>> =>
  requiredMapValue(await getGroupDayPricesByGroupIds([groupId]), groupId);

const groupDayPriceRows = (ids: readonly number[]) =>
  typedSql<RowsStatement<DayPriceRow>>(
    sql`SELECT listingPrice.listing_id, listingPrice.price_id, listingPrice.unit_price
       FROM listing_prices AS listingPrice
       JOIN group_listings AS groupListing
         ON groupListing.listing_id = listingPrice.listing_id
        AND listingPrice.price_id LIKE (groupListing.group_id || '/%')
      WHERE listingPrice.price_type = ${PRICE_TYPE_GROUP_DAY}
        AND groupListing.group_id IN (${sqlList(ids)})`,
  );

export const groupDayPricesPart = (groupId: number) =>
  projectPageRows(groupDayPriceRows([groupId]), foldGroupDayRows);

/** Per-day member overrides for several groups in one query, keyed by group id.
 * Every requested group is present. Joins `group_listings` to read only current
 * members' `group_day` rows, matching {@link getGroupDayPrices}. Splits results
 * by the `price_id` group prefix for the requested groups. */
export const getGroupDayPricesByGroupIds = (
  groupIds: readonly number[],
): Promise<Map<number, Map<number, Map<number, number>>>> =>
  loadByUniqueIds(groupIds, async (ids) => {
    const rows = await queryAll(groupDayPriceRows(ids));
    return foldGroupedForKeys(
      ids,
      (row: DayPriceRow) => parseGroupDayPriceId(row.price_id).groupId,
      foldGroupDayRows,
    )(rows);
  });

/** A full replace of a listing's per-day prices. These rows are the SOURCE of
 * truth, so the write paths pass the submitted prices rather than re-derive
 * from a column. `undefined` normalises to an empty map here, the one place
 * that default lives.
 *
 * The inserts are a SINGLE multi-row statement, so a full replace is at most
 * two statements however many day counts are offered. The write paths run
 * inside an interactive transaction, where per-row inserts cross the
 * round-trip guard. Reserved rows are left untouched. */
export const dayCountPriceStatements = (
  listingId: number,
  dayPrices: DayPrices | undefined,
): SqlStatement[] => {
  const rows = dayPriceRows(
    listingId,
    dayPrices,
    PRICE_TYPE_DAY_COUNT,
    (days) => days,
  );
  return [
    priceDimensionDelete(PRICE_TYPE_DAY_COUNT)(listingId),
    ...multiInsertPriceStatements(rows),
  ];
};

/** One `listing_prices` `day_count` row: the day count it prices and its
 * per-unit price. */
const DayCountPriceRowSchema = v.object({
  priceId: v.string(),
  unitPrice: v.number(),
});

/** One listing's per-day-count prices from its `day_count` rows as a
 * {@link DayPrices} map. Used when a partial update cannot supply day prices,
 * matching how loaders project the rows in bulk. Empty when none exist. */
export const getListingDayPrices = async (
  listingId: number,
): Promise<DayPrices> => {
  const result = await execute(
    from(tables.listing_prices)
      .where({ listingId, priceType: PRICE_TYPE_DAY_COUNT })
      .pick("priceId", "unitPrice"),
  );
  return dayPricesFromRows(
    v.parse(v.array(DayCountPriceRowSchema), result.rows),
  );
};

/** Replace day prices, finish any relationship change that depends on them, then
 * check every edge against the saved listing's final state. */
export const writeListingDayCounts = async (
  tx: TxScope,
  listingId: number,
  dayPrices: DayPrices | undefined,
  finishRelationships?: () => Promise<void>,
): Promise<void> => {
  for (const stmt of dayCountPriceStatements(listingId, dayPrices)) {
    await tx.execute(stmt);
  }
  if (finishRelationships) await finishRelationships();
  await requireTouchingRelationshipsTx(tx, listingId);
};
