/**
 * The sale state of one group's member listings: how many members the group
 * holds and how many of them are active. The group page's Actions tab reads
 * it to offer only the switch that changes something.
 */

import { projectPageRows } from "#db/fill-together.ts";
import { type RowsStatement, sql, typedSql } from "#db/sql.ts";
import { requireValue } from "#shared/required-value.ts";

export type GroupSaleState = {
  readonly activeCount: number;
  readonly listingCount: number;
};

/** Read a group's member count and how many members are active. No listing
 * row is read, so nothing is decrypted. A group with no members reports zero
 * for both. */
export const groupSaleStatePart = (groupId: number) =>
  projectPageRows(
    typedSql<RowsStatement<GroupSaleState>>(
      sql`SELECT COUNT(listing.id) AS listingCount,
            COALESCE(SUM(listing.active), 0) AS activeCount
       FROM group_listings AS groupListing
       JOIN listings AS listing ON listing.id = groupListing.listing_id
      WHERE groupListing.group_id = ${groupId}`,
    ),
    ([row]) => requireValue(row, "Missing group sale counts"),
  );
