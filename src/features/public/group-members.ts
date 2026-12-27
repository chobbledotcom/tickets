/** Pure public group membership and catalog selection helpers. */

import { buildBookingTree } from "#booking/build-tree.ts";
import {
  packageBundleLimit,
  packageLimitInfo,
  treePackageBundleMinimum,
} from "#booking/package-cap.ts";
import { buildPagePackage } from "#booking/page-packages.ts";
import {
  type PackagePrices,
  packageMemberMaps,
} from "#db/groups/statements.ts";
import { requiredMapValue } from "#fp";
import { isPublicListing } from "#shared/listing-visibility.ts";
import type {
  Group,
  GroupListing,
  GroupWithMembers,
  ListingWithCount,
} from "#types";
import type { PackageCapacity } from "./child-listings.ts";
import { distinctListings } from "./ticket-listings.ts";

type PublicGroupSummary = Pick<Group, "description" | "name" | "slug">;

const publicGroupSummary = ({
  group,
}: GroupWithMembers): PublicGroupSummary => ({
  description: group.description,
  name: group.name,
  slug: group.slug,
});

/** Public JSON summary for one listed group or package, with its booking URL. */
export const publicGroupListItem = (
  loaded: GroupWithMembers,
): PublicGroupSummary & { url: string } => ({
  ...publicGroupSummary(loaded),
  url: `/ticket/${loaded.group.slug}`,
});

/** Whether `member` appears on this group's public booking page. A package is
 * one product built from every member, so a hidden member stays in the bundle.
 * A regular group offers a hidden member only when it ticked the group's
 * "Show hidden listings" box. */
export const buyerSeesMember = (
  group: Group,
  member: ListingWithCount,
): boolean => group.isPackage || group.showHiddenListings || !member.hidden;

export const withMembers = (
  candidates: readonly Group[],
  members: ReadonlyMap<number, ListingWithCount[]>,
): GroupWithMembers[] =>
  candidates.map((group) => ({
    group,
    members: requiredMapValue(members, group.id).filter((member) =>
      buyerSeesMember(group, member),
    ),
  }));

export type Selection = {
  groups: GroupWithMembers[];
  listings: ListingWithCount[];
};

export type CatalogRows =
  | Selection
  | {
      active: ListingWithCount[];
      candidates: Group[];
      listings: ListingWithCount[];
    };

export const catalogRows = (
  all: ListingWithCount[],
  candidates: Group[],
): CatalogRows => ({
  active: all.filter((listing) => listing.active),
  candidates,
  listings: all.filter(isPublicListing),
});

/** The direct page and the catalogue must agree on the smallest whole bundle. */
export const packageFits = (
  group: Group,
  members: readonly ListingWithCount[],
  prices: PackagePrices,
  capacity: PackageCapacity,
): boolean => {
  if (members.length < prices.quantities.size) return false;
  const listings = capacity.ticketsFor(members);
  const ids = members.map((member) => member.id);
  const { childrenByParentId, groupRemainingByGroupId, groupIdsByListingId } =
    capacity;
  const tree = buildBookingTree({
    childrenByParentId,
    listings,
    packages: [buildPagePackage(group, ids, prices)],
  });
  const limits = packageLimitInfo(
    listings,
    childrenByParentId,
    groupRemainingByGroupId,
    groupIdsByListingId,
  );
  return (
    treePackageBundleMinimum(tree, listings) <= packageBundleLimit(tree, limits)
  );
};

export type PricesByGroup = ReadonlyMap<number, GroupListing[]>;

/** A regular group needs one suitable member. A package must fit as a whole. */
export const eligibleGroups = (
  entries: GroupWithMembers[],
  blocked: ReadonlySet<number>,
  prices: PricesByGroup,
  capacity: PackageCapacity,
) =>
  entries.filter(({ group, members }) => {
    if (!group.isPackage)
      return members.some((member) => !blocked.has(member.id));
    if (members.length === 0) return false;
    const rows = requiredMapValue(prices, group.id);
    return packageFits(
      group,
      members,
      {
        ...packageMemberMaps(rows),
        dayPrices: new Map(),
      },
      capacity,
    );
  });

export const groupsOf = (entries: GroupWithMembers[]) =>
  entries.map(({ group }) => group);

export const allMembers = (entries: GroupWithMembers[]) =>
  entries.flatMap(({ members }) => members);

/** A package is bought as one whole bundle, so one member unavailable on the
 *  chosen date makes the whole bundle sold out for that date. */
export const soldOutPackageIds = (
  groupList: readonly GroupWithMembers[],
  unavailableIds: ReadonlySet<number>,
): ReadonlySet<number> =>
  new Set(
    groupList
      .filter(
        ({ group, members }) =>
          group.isPackage &&
          members.some(
            (member) =>
              member.listingType === "daily" && unavailableIds.has(member.id),
          ),
      )
      .map(({ group }) => group.id),
  );

export type CatalogSelection = {
  candidates: Group[];
  ids: number[];
  known: ListingWithCount[];
  packages: Group[];
};

export const catalogSelection = (rows: CatalogRows): CatalogSelection => {
  const candidates = "groups" in rows ? groupsOf(rows.groups) : rows.candidates;
  const packages = candidates.filter((group) => group.isPackage);
  const known =
    "groups" in rows
      ? distinctListings([...allMembers(rows.groups), ...rows.listings])
      : rows.active;
  return {
    candidates,
    ids: known.map((row) => row.id),
    known,
    packages,
  };
};
