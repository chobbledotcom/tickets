/** Loads public group members and decides which group booking links work. */

import { buildBookingTree } from "#booking/build-tree.ts";
import {
  packageBundleLimit,
  packageLimitInfo,
  treePackageBundleMinimum,
} from "#booking/package-cap.ts";
import { buildPagePackage } from "#booking/page-packages.ts";
import {
  datelessGroupRemainingForListingsPart,
  linkedGroupCapacityRowsPart,
} from "#db/attendees/capacity/groups.ts";
import {
  combinePageParts,
  knownPart,
  type PagePart,
  readPage,
} from "#db/fill-together.ts";
import {
  type PackagePrices,
  packageMemberMaps,
} from "#db/groups/statements.ts";
import { listingGroups } from "#db/groups/table.ts";
import {
  activeGroupMembersPart,
  allGroupRowsPart,
  getListingsByGroupIds,
  groupPackagePricesPart,
  groups,
  indexGroupMembers,
  primeGroupsCache,
} from "#db/groups.ts";
import { addPageImageUrls } from "#db/image-urls.ts";
import { getGroupCardImages } from "#db/images.ts";
import {
  listingIdsWithLinks,
  listingParents,
  nonStandaloneChildIdsPart,
  readWithListingLinks,
} from "#db/listing-parents.ts";
import {
  allListingsPart,
  getListingsWithCountsByIds,
  listingSnapshot,
  primeListingsCache,
} from "#db/listings/records.ts";
import { publicPageCache } from "#db/public-page-reads.ts";
import { equal } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { byId, compact, mapNotNullish, requiredMapValue } from "#fp";
import { isPublicListing } from "#shared/listing-visibility.ts";
import type {
  Group,
  GroupListing,
  GroupWithMembers,
  ItemImageColumns,
  ListingWithCount,
} from "#types";
import {
  loadPackageCapacity,
  type PackageCapacity,
  ticketCapacity,
} from "./child-listings.ts";
import { loadDiscovery } from "./discovery.ts";
import { distinctListings, listingBatch } from "./ticket-listings.ts";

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

/** Batch-load first images for public group cards when card display mode is on. */
export const loadGroupCardImages = (
  galleryView: boolean,
  groupList: readonly Group[],
): Promise<Map<number, ItemImageColumns> | undefined> =>
  galleryView
    ? getGroupCardImages(groupList.map((group) => group.id))
    : Promise.resolve(undefined);

/** Resolve embedded image shortcodes across a catalog page's intro, items, and footer. */
export const addCatalogPageImageUrls = (
  listings: readonly { description: string }[],
  groupList: readonly Group[],
  intro: string | null,
): Promise<void> =>
  addPageImageUrls([
    intro,
    ...listings.map((item) => item.description),
    ...groupList.map((group) => group.description),
    settingsRead.siteFooter,
  ]);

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

const groupIds = (candidates: readonly Group[]) =>
  candidates.map((group) => group.id);

const activeMembers = (candidates: readonly Group[]) =>
  getListingsByGroupIds(groupIds(candidates), true);

const selectedGroups = async (candidates: readonly Group[]) =>
  withMembers(candidates, await activeMembers(candidates));

const visibleGroups = (scope: "all" | "packages", all: readonly Group[]) =>
  all.filter((group) => !group.hidden && (scope === "all" || group.isPackage));

const publicGroups = async (scope: "all" | "packages") =>
  visibleGroups(scope, await groups.getAll());

type Selection = { groups: GroupWithMembers[]; listings: ListingWithCount[] };

/** A category or menu can name a listing both directly and through a group. */
export const selectedCatalog = async (
  candidates: readonly Group[],
  listingIds: number[],
): Promise<Selection> => {
  const active = await activeMembers(candidates);
  const groups = withMembers(candidates, active);
  const members = byId([...active.values()].flat());
  const missing = listingIds.filter((id) => !members.has(id));
  const extra = byId(compact(await getListingsWithCountsByIds(missing)));
  const listings = mapNotNullish(
    (id: number) => members.get(id) ?? extra.get(id),
  )(listingIds);
  return { groups, listings };
};

export type CatalogRows =
  | Selection
  | {
      active: ListingWithCount[];
      candidates: Group[];
      listings: ListingWithCount[];
    };

const catalogRows = async (
  all: ListingWithCount[],
  candidates: Group[],
  fresh: boolean,
): Promise<CatalogRows> => {
  const listings = all.filter(isPublicListing);
  if (!fresh || !candidates.length)
    return { groups: await selectedGroups(candidates), listings };
  return {
    active: all.filter((listing) => listing.active),
    candidates,
    listings,
  };
};

const visibleGroupMembersPart = (scope: "all" | "packages") =>
  activeGroupMembersPart(
    from(tables.groups)
      .where((group) =>
        scope === "all"
          ? equal(group.hidden, 0)
          : [equal(group.hidden, 0), equal(group.isPackage, 1)],
      )
      .values((group) => group.id),
  );

/** Read all groups with one peer part in one fresh batch. */
const freshGroupsWith = async <T>(
  scope: "all" | "packages",
  peer: PagePart<T>,
) => {
  const { groups: allGroups, peer: value } = await readPage({
    groups: allGroupRowsPart(),
    peer,
  });
  primeGroupsCache(allGroups);
  return { candidates: visibleGroups(scope, allGroups), value };
};

/** Keep hidden members for bundles, but never give them their own card. */
export const loadCatalogRows = async (
  scope: "all" | "packages",
): Promise<CatalogRows> => {
  if (publicPageCache() !== undefined) {
    const { candidates, value: all } = await freshGroupsWith(
      scope,
      allListingsPart(),
    );
    primeListingsCache(all);
    return catalogRows(all, candidates, true);
  }
  const { fresh, rows } = listingSnapshot();
  const [all, candidates] = await Promise.all([rows, publicGroups(scope)]);
  return catalogRows(all, candidates, fresh);
};

/** Walk the catalogue in its original order. The same links supply group limits. */
const catalogMembers = async (rows: CatalogRows, ids: number[]) => {
  if ("groups" in rows) return rows.groups;
  const links = await listingGroups.getIdsByKeys(ids);
  const members = rows.active.map((member) => ({
    groupIds: listingGroups.idsFor(links, member.id),
    member,
  }));
  const byGroup = indexGroupMembers(groupIds(rows.candidates), members);
  return withMembers(rows.candidates, byGroup);
};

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

type PricesByGroup = ReadonlyMap<number, GroupListing[]>;

const packagePrices = (packages: readonly Group[]) =>
  groupPackagePricesPart(groupIds(packages));

/** A regular group needs one suitable member. A package must fit as a whole. */
const eligibleGroups = (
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

const groupsOf = (entries: GroupWithMembers[]) =>
  entries.map(({ group }) => group);

const allMembers = (entries: GroupWithMembers[]) =>
  entries.flatMap(({ members }) => members);

/** A directory needs structural links for regular groups, not a stock check
 * for each parent. Only package members need capacity. */
const directory = async <T>(
  entries: GroupWithMembers[],
  details: PagePart<T>,
  prices?: PricesByGroup,
) => {
  const packages = entries.filter(({ group }) => group.isPackage);
  const { all: members, ids: packageIds } = listingBatch(allMembers(packages));
  const ids =
    packages.length === entries.length
      ? packageIds
      : listingBatch(allMembers(entries)).ids;
  const data = await readWithListingLinks({
    groupKeys: packageIds,
    ids,
    part: combinePageParts(
      {
        details,
        prices: prices ? knownPart(prices) : packagePrices(groupsOf(packages)),
        remaining: packages.length
          ? datelessGroupRemainingForListingsPart(packageIds)
          : knownPart<ReadonlyMap<number, number>>(new Map()),
      },
      (values) => values,
    ),
  });
  const [parents, capacity] = await Promise.all([
    listingParents.getIdsByKeys(ids),
    loadPackageCapacity(members, data.remaining),
  ]);
  const kept = eligibleGroups(
    entries,
    listingIdsWithLinks(parents),
    data.prices,
    capacity,
  );
  return { details: data.details, groups: groupsOf(kept) };
};

const directoryEntries = async (scope: "all" | "packages") => {
  const { candidates, value: members } = await freshGroupsWith(
    scope,
    visibleGroupMembersPart(scope),
  );
  return withMembers(
    candidates,
    indexGroupMembers(groupIds(candidates), members),
  );
};

export const loadGroupDirectory = async <T>(
  scope: "all" | "packages",
  details: PagePart<T>,
) => directory(await directoryEntries(scope), details);

/** The admin overview already holds the members and can also hold the prices. */
export const packageShareable = async (
  entry: GroupWithMembers,
  prices: GroupListing[] | undefined,
) => {
  const result = await directory(
    [entry],
    knownPart(null),
    prices && new Map([[entry.group.id, prices]]),
  );
  return result.groups.length > 0;
};

/** Cards and direct links use one decision for the union of their listings. */
export const loadCatalog = async <T>(
  rows: CatalogRows,
  details: PagePart<T>,
  stockFor: "linked" | "displayed" | "order" = "displayed",
  date: string | null = null,
) => {
  const candidates = "groups" in rows ? groupsOf(rows.groups) : rows.candidates;
  const packages = candidates.filter((group) => group.isPackage);
  const known =
    "groups" in rows
      ? distinctListings([...allMembers(rows.groups), ...rows.listings])
      : rows.active;
  const ids = known.map((row) => row.id);
  const part = combinePageParts(
    {
      blocked: nonStandaloneChildIdsPart(ids),
      details,
      pricesByGroup: packagePrices(packages),
      stockRows: linkedGroupCapacityRowsPart(ids),
    },
    (values) => values,
  );
  const data = await readWithListingLinks({ ids, part });
  const entries = await catalogMembers(rows, ids);
  const selected =
    "groups" in rows
      ? known
      : distinctListings([...allMembers(entries), ...rows.listings]);
  const demand =
    stockFor === "linked" && packages.length ? "displayed" : stockFor;
  const discovery = await loadDiscovery(selected, demand, data.blocked, date, {
    stockRows: data.stockRows,
  });
  const { classification, membership, stock } = discovery;
  const capacity = ticketCapacity(
    discovery.all,
    discovery.childrenByParent,
    stock.ownRemaining,
    {
      groupIdsByListingId: membership,
      groupRemainingByGroupId: stock.remaining,
    },
  );
  const blocked = new Set([
    ...classification.childIds,
    ...classification.soldOutParentIds,
  ]);
  return {
    capacity,
    classification,
    dateSnapshot: discovery.dateSnapshot,
    details: data.details,
    groups: eligibleGroups(entries, blocked, data.pricesByGroup, capacity),
    orderRemaining: stock.allRemaining,
    pricesByGroup: data.pricesByGroup,
  };
};

/** An explicit link can point at a hidden group. Keep the caller's order. */
export const bookableGroups = async (candidates: readonly Group[]) => {
  if (candidates.length === 0) return [];
  const groups = await selectedGroups(candidates);
  if (candidates.every((group) => group.isPackage))
    return (await directory(groups, knownPart(null))).groups;
  const result = await loadCatalog(
    { groups, listings: [] },
    knownPart(null),
    "linked",
  );
  return groupsOf(result.groups);
};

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
