import { buildGroupCountSql } from "#db/capacity.ts";
import {
  combinePageParts,
  pageRows,
  projectPageRows,
} from "#db/fill-together.ts";
import {
  inQuery,
} from "#db/select/expression.ts";
import { mapById } from "#fp";
import { mapMapValues } from "#shared/fp-records.ts";
import {
  cappedGroupDailyParts,
  cappedGroups,
  cappedGroupTotals,
  listingGroupIds,
  remainingOf,
} from "./capped-groups.ts";
import { dailyCountsPart } from "./listing.ts";
import { perDayLoads } from "./range.ts";

export const cappedGroupsAmongListings = (listingIds: readonly number[]) =>
  listingIds.length > 0
    ? cappedGroups((group) => inQuery(group.id, listingGroupIds(listingIds)))
    : null;

/** Date-less remaining for each capped group that holds one of `listingIds`,
 * read with the page's batch. The group ids come from the `group_listings`
 * subquery, so the caller needs no membership read of its own. */
export const datelessGroupRemainingForListingsPart = (
  listingIds: readonly number[],
) =>
  projectPageRows(
    listingIds.length
      ? cappedGroupTotals(cappedGroupsAmongListings(listingIds), (group) =>
        buildGroupCountSql(null, null, group.id)
      )
      : null,
    remainingOf,
  );

/** Daily remaining for each capped group that holds one of `listingIds`,
 * read with the page's batch. The group ids come from the `group_listings`
 * subquery, so the caller needs no membership read of its own. */
export const groupPerDayForListingsPart = (
  listingIds: readonly number[],
  days: string[],
) =>
  dailyCountsPart(listingIds.length ? [0] : [], () =>
    cappedGroupDailyParts(cappedGroupsAmongListings(listingIds), days),
  );

