// effects: pure
/**
 * Unified deterministic order for listings, regular groups, and packages.
 *
 * 1. `sortOrder` ASC (0 = unmoved, shows first). Groups use min member order.
 * 2. Tier ASC: undated standard / concealed (0), dated standard (1), daily (2).
 * 3. Earliest date / next bookable date ASC (missing last), then name ASC.
 * 4. Tiebreaker: group before listing, then id ASC.
 */

import { minWith } from "@std/collections/min-with";
import type { Holiday } from "#features/holidays/db.ts";
import { mapNotNullish } from "#fp";
import { compareOptionalDates } from "#shared/attendees/list-controls.ts";
import { getNextBookableDate } from "#shared/dates/index.ts";
import type { Group, GroupWithMembers, Listing, SortableListing } from "#types";

/** The values the order is built from: the place an operator chose, then
 *  the values the automatic order reads. */
export type OrderedListing = SortableListing & Pick<Listing, "sortOrder">;

/** A group member carrying the fields needed to derive the group's sort key. */
type GroupSortMember = OrderedListing & Pick<Listing, "hidden">;

/** Precomputed deterministic sort key shared by listings and groups. */
type CatalogSortKey = {
  readonly dateKey: string | null;
  readonly id: number;
  readonly kind: "group" | "listing";
  readonly name: string;
  readonly sortOrder: number;
  readonly tier: 0 | 1 | 2;
};

/** Select the members that represent a group publicly. Concealed packages hide
 *  every member detail. Other groups prefer non-hidden members and fall back
 *  to all given members when every member is hidden. */
export const visibleGroupMembers = <T extends Pick<Listing, "hidden">>(
  group: Pick<Group, "hidePackageListings" | "isPackage">,
  members: readonly T[],
): T[] => {
  if (group.isPackage && group.hidePackageListings) return [];
  const publicMembers = members.filter((member) => !member.hidden);
  return publicMembers.length > 0 ? publicMembers : [...members];
};

const earliestDate = (dates: readonly string[]): string | null => {
  const earliest = minWith(dates, (a, b) => a.localeCompare(b));
  return earliest === undefined ? null : earliest;
};

const listingTierAndDate = (
  listing: OrderedListing,
  holidays: Holiday[],
): Pick<CatalogSortKey, "dateKey" | "tier"> => {
  if (listing.listingType === "daily") {
    return { dateKey: getNextBookableDate(listing, holidays), tier: 2 };
  }
  return listing.date === ""
    ? { dateKey: null, tier: 0 }
    : { dateKey: listing.date, tier: 1 };
};

/** Compute the unified catalog sort key for one listing. */
export const listingSortKey = (
  listing: OrderedListing,
  holidays: Holiday[],
): CatalogSortKey => ({
  ...listingTierAndDate(listing, holidays),
  id: listing.id,
  kind: "listing",
  name: listing.name,
  sortOrder: listing.sortOrder,
});

const groupTierAndDate = (
  considered: readonly GroupSortMember[],
  holidays: Holiday[],
): Pick<CatalogSortKey, "dateKey" | "tier"> => {
  const datedStandard = considered.filter(
    (member) => member.listingType === "standard" && member.date !== "",
  );
  if (datedStandard.length > 0) {
    return {
      dateKey: earliestDate(datedStandard.map((member) => member.date)),
      tier: 1,
    };
  }
  if (considered.some((member) => member.listingType === "standard")) {
    return { dateKey: null, tier: 0 };
  }
  const nextDates = mapNotNullish((member: GroupSortMember) =>
    getNextBookableDate(member, holidays),
  )(considered);
  return { dateKey: earliestDate(nextDates), tier: 2 };
};

/** Compute the unified catalog sort key for one group from its members. */
export const groupSortKey = (
  group: Pick<Group, "hidePackageListings" | "id" | "isPackage" | "name">,
  members: readonly GroupSortMember[],
  holidays: Holiday[],
): CatalogSortKey => {
  const considered = visibleGroupMembers(group, members);
  const schedule =
    considered.length === 0
      ? { dateKey: null, sortOrder: 0, tier: 0 as const }
      : {
          ...groupTierAndDate(considered, holidays),
          sortOrder: Math.min(...considered.map((member) => member.sortOrder)),
        };
  return {
    ...schedule,
    id: group.id,
    kind: "group",
    name: group.name,
  };
};

const KIND_RANK: Record<CatalogSortKey["kind"], number> = {
  group: 0,
  listing: 1,
};

/** Total comparator over precomputed catalog sort keys. */
const compareCatalogSortKeys = (a: CatalogSortKey, b: CatalogSortKey): number =>
  a.sortOrder - b.sortOrder ||
  a.tier - b.tier ||
  compareOptionalDates(a.dateKey, b.dateKey) ||
  a.name.localeCompare(b.name) ||
  KIND_RANK[a.kind] - KIND_RANK[b.kind] ||
  a.id - b.id;

/** Sort heterogeneous items paired with precomputed catalog sort keys. */
export const sortWithCatalogKeys = <T>(
  items: readonly { readonly item: T; readonly key: CatalogSortKey }[],
): T[] =>
  items
    .toSorted((a, b) => compareCatalogSortKeys(a.key, b.key))
    .map(({ item }) => item);

/** Sort homogeneous items by a catalog sort key computed once per item. */
export const sortByCatalogKey = <T>(
  items: readonly T[],
  keyOf: (item: T) => CatalogSortKey,
): T[] =>
  sortWithCatalogKeys(items.map((item) => ({ item, key: keyOf(item) })));

/** Sort groups (or packages) in unified catalog order. */
export const sortGroups = <T extends GroupWithMembers>(
  groupList: readonly T[],
  holidays: Holiday[],
): T[] =>
  sortByCatalogKey(groupList, ({ group, members }) =>
    groupSortKey(group, members, holidays),
  );
