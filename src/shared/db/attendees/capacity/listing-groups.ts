import { buildGroupCountSql } from "#db/capacity.ts";
import { pageRows, projectPageRows } from "#db/fill-together.ts";
import { activeGroupListingIdsQuery } from "#db/groups/table.ts";
import {
  type Condition,
  type Expr,
  hasIdsToRead,
  type IdFilter,
  idAmong,
  inQuery,
  or,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { capacityRuleTypeSql } from "#shared/capacity/rules.ts";
import {
  cappedGroupDailyParts,
  cappedGroups,
  cappedGroupTotals,
  groupIdsForListingQuery,
  type ListingIdQuery,
  listingGroupIds,
  remainingOf,
} from "./capped-groups.ts";
import { emptyDailyCountsPart } from "./listing.ts";

export const listingLinkIds = (
  key: (link: Node<"listing_parents">) => Expr<number>,
  value: (link: Node<"listing_parents">) => Expr<number>,
  listingIds: IdFilter,
) =>
  from(tables.listing_parents)
    .where((link) => idAmong(key(link), listingIds))
    .values(value);

export const directChildListingIds = (listingIds: IdFilter) =>
  listingLinkIds(
    (link) => link.parentListingId,
    (link) => link.childListingId,
    listingIds,
  );

export const relatedListingIds = (
  listingIds: IdFilter,
  neighbours: readonly ListingIdQuery[],
  also?: (listing: Node<"listings">) => Condition,
) =>
  from(tables.listings)
    .as("relatedListing")
    .where((listing) => [
      or(
        idAmong(listing.id, listingIds),
        ...neighbours.map((ids) => inQuery(listing.id, ids)),
      ),
      ...(also ? [also(listing)] : []),
    ])
    .values((listing) => listing.id);

export const cappedGroupsAmongListings = (listingIds: IdFilter) =>
  hasIdsToRead(listingIds)
    ? cappedGroups((group) => inQuery(group.id, listingGroupIds(listingIds)))
    : null;

const datelessGroupTotalsQuery = (listingIds: IdFilter) =>
  hasIdsToRead(listingIds)
    ? cappedGroupTotals(
        cappedGroups((group) =>
          inQuery(
            group.id,
            groupIdsForListingQuery(
              relatedListingIds(
                listingIds,
                [directChildListingIds(listingIds)],
                (listing) =>
                  capacityRuleTypeSql("dateLessCap", listing.listingType),
              ),
            ),
          ),
        ),
        (group) => buildGroupCountSql(null, null, group.id),
      )
    : null;

/** Date-less capped-group totals for cumulative listings and their direct
 * children, read with the page's batch. */
export const datelessGroupTotalsForListingsPart = (listingIds: IdFilter) =>
  pageRows(datelessGroupTotalsQuery(listingIds));

/** Date-less remaining for the capped groups reached from cumulative listings
 * and their direct children, read with the page's batch. The group ids come
 * from the `group_listings` subquery, so the caller needs no membership read
 * of its own. */
export const datelessGroupRemainingForListingsPart = (listingIds: IdFilter) =>
  projectPageRows(datelessGroupTotalsQuery(listingIds), remainingOf);

/** Date-less capped-group totals for the members of these groups, read with
 * the page's batch through the membership query. */
export const datelessGroupTotalsForGroupMembersPart = (groupIds: IdFilter) =>
  datelessGroupTotalsForListingsPart(activeGroupListingIdsQuery(groupIds));

/** Daily remaining for each capped group that holds one of `listingIds`,
 * read with the page's batch. The group ids come from the `group_listings`
 * subquery, so the caller needs no membership read of its own. */
export const groupPerDayForListingsPart = (
  listingIds: readonly number[],
  days: string[],
) => {
  const caps = cappedGroupsAmongListings(listingIds);
  return caps ? cappedGroupDailyParts(caps, days) : emptyDailyCountsPart();
};
