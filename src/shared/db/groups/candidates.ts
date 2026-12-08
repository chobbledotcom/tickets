/** The listings a group's "add listings" form can offer. */

import { LISTING_ORDER_SQL } from "#db/listings/select.ts";
import { readRows } from "#db/read.ts";
import { equal, notInQuery } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  resolveListingDate,
  resolveListingDefaults,
} from "#shared/listing-defaults.ts";
import type { OrderedListing } from "#shared/sort-listings.ts";
import type { LinkableItem } from "#types";

/** A candidate listing for the form: enough to sort it, name it, and show
 *  whether it is active. The form needs nothing else, so this read skips
 *  money, day-price, and image subqueries, plus encrypted columns beyond the
 *  name. Its availability fields hold the resolved values, so it sorts like a
 *  full listing record. */
export type GroupListingCandidate = OrderedListing &
  Pick<LinkableItem, "active">;

const CANDIDATE_COLUMNS = [
  "id",
  "name",
  "active",
  "date",
  "listingType",
  "bookableDays",
  "customisableDays",
  "durationDays",
  "minimumDaysBefore",
  "maximumDaysAfter",
  "sortOrder",
  // The form sorts daily listings by their next bookable date, which reads the
  // three availability fields above. Those fields can inherit site defaults, so
  // the query fetches `useDefaults` and applies site settings before returning.
  "useDefaults",
] as const;

/**
 * Listings that are NOT already in the given group. Membership is many-to-many,
 * so a listing already in another group is still a valid candidate here. Only
 * this group's current members are excluded.
 */
export const getListingsNotInGroup = async (
  groupId: number,
): Promise<GroupListingCandidate[]> => {
  const memberIds = from(tables.group_listings)
    .where((member) => equal(member.groupId, groupId))
    .values((member) => member.listingId);
  const rows = await readRows(
    from(tables.listings)
      .where((listing) => notInQuery(listing.id, memberIds))
      .orderBy(() => [LISTING_ORDER_SQL.created_desc])
      .pick(...CANDIDATE_COLUMNS),
  );
  return rows.map((row) => {
    // The flag is no longer needed once settings are applied. Leaving it on
    // the candidate risks a second, pointless overlay.
    const { useDefaults: _resolved, ...candidate } = resolveListingDefaults(
      resolveListingDate(row),
      settingsRead.listingDefaults,
      settingsRead.features.logistics,
    );
    return candidate;
  });
};
