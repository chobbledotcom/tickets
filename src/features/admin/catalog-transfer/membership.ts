/**
 * Group-membership helpers used only by catalog import/export, kept out of
 * `#db/groups.ts` so the transfer feature owns its own plumbing.
 *
 * The writes batch into at most two multi-row INSERTs. A statement per member
 * passes {@link TRANSACTION_ROUNDTRIP_THRESHOLD} on a ~30-member export.
 */

import { pageRows } from "#db/fill-together.ts";
import { PRICE_TYPE_GROUP, PRICE_TYPE_GROUP_DAY } from "#db/price-types.ts";
import { tables } from "#db/select/tables.ts";
import {
  type RowsStatement,
  type SqlStatement,
  sql,
  sqlLiteral,
  typedSql,
} from "#db/sql.ts";
import { insertingAll } from "#db/write.ts";
import { type DayPrices, type GroupListing, parseDayPrices } from "#types";

const listingGroupMembershipsStatement = (listingId: number) =>
  typedSql<RowsStatement<GroupListing>>(
    sql`SELECT groupListing.group_id AS groupId, groupListing.listing_id AS listingId, groupListing.quantity,
            (SELECT listingPrice.unit_price FROM listing_prices AS listingPrice
               WHERE listingPrice.listing_id = groupListing.listing_id
                 AND listingPrice.price_type = ${sqlLiteral(PRICE_TYPE_GROUP)}
                 AND listingPrice.price_id = CAST(groupListing.group_id AS TEXT))
              AS packagePrice
       FROM group_listings AS groupListing
      WHERE groupListing.listing_id = ${listingId} ORDER BY groupListing.group_id ASC`,
  );

/** Every group a listing belongs to, with this listing's per-package override
 * and quantity — the membership facet a catalog export captures for one listing.
 * A `null` `packagePrice` means "no override". `quantity` defaults to 1. The
 * flat override lives in the `group` dimension of `listing_prices` (the
 * `group_listings.package_price` column was retired), read back by subquery. */
export const listingGroupMembershipsPart = (listingId: number) =>
  pageRows(listingGroupMembershipsStatement(listingId));

/** One membership to (re)create on catalog import: which listing joins which
 * group, with its package override, quantity, and per-day overrides. */
export type ImportedMembership = {
  groupId: number;
  listingId: number;
  packagePrice: number | null;
  quantity: number;
  dayPrices: DayPrices;
};

/** The (at most two) batched statements that create every membership row plus
 * its price overrides. The `group_listings` row carries only membership +
 * `quantity`. The flat package override and each per-day override are `group` /
 * `group_day` rows in `listing_prices` (the `group_listings.package_price` column
 * was retired). Targeted inserts (no group-wide delete), so importing into an
 * already-populated package never disturbs its other members. */
export const membershipStatements = (
  memberships: readonly ImportedMembership[],
): SqlStatement[] => {
  const memberRows = memberships.map((m) => ({
    groupId: m.groupId,
    listingId: m.listingId,
    quantity: m.quantity,
  }));
  // A `null` package price means "no override" — write no `group` row for it.
  const flatRows = memberships.flatMap((m) =>
    m.packagePrice === null
      ? []
      : [
          {
            listingId: m.listingId,
            priceId: String(m.groupId),
            priceType: PRICE_TYPE_GROUP,
            unitPrice: m.packagePrice,
          },
        ],
  );
  const dayRows = memberships.flatMap((m) =>
    Object.entries(parseDayPrices(m.dayPrices)).map(([days, price]) => ({
      listingId: m.listingId,
      priceId: `${m.groupId}/${days}`,
      priceType: PRICE_TYPE_GROUP_DAY,
      unitPrice: price,
    })),
  );
  return [
    ...insertingAll(tables.group_listings, memberRows),
    ...insertingAll(tables.listing_prices, [...flatRows, ...dayRows]),
  ];
};
