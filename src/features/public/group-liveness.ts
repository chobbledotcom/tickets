/** Loads public group members and decides which group booking links work. */

import {
  datelessGroupRemainingForGroupMembersPart,
  datelessGroupRemainingForListingsPart,
  linkedGroupCapacityRowsPart,
  type StockCapacityRows,
} from "#db/attendees/capacity/groups.ts";
import {
  combinePageParts,
  knownPart,
  type PagePart,
  readPage,
} from "#db/fill-together.ts";

import { activeGroupListingIdsQuery, listingGroups } from "#db/groups/table.ts";
import {
  activeGroupMembersPart,
  allGroupRowsPart,
  getListingsByGroupIds,
  groupPackagePricesPart,
  indexGroupMembers,
  primeGroupsCache,
} from "#db/groups.ts";
import { addPageImageUrls } from "#db/image-urls.ts";
import { getGroupCardImages } from "#db/images.ts";
import { activeListingIdsQuery } from "#db/listing-ids.ts";
import {
  listingIdsWithLinks,
  listingLinksForListingsPart,
  listingParents,
  nonStandaloneChildIdsPart,
  primeListingLinks,
  readWithListingLinks,
} from "#db/listing-parents.ts";
import {
  allListingsPart,
  getListingsWithCountsByIds,
  primeListingsCache,
} from "#db/listings/records.ts";
import { equal } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { byId, compact, mapNotNullish, requiredMapValue } from "#fp";
import type {
  Group,
  GroupListing,
  GroupWithMembers,
  ItemImageColumns,
  ListingWithCount,
} from "#types";
import { loadPackageCapacity, ticketCapacity } from "./child-listings.ts";
import { loadDiscovery } from "./discovery.ts";
import {
  allMembers,
  type CatalogRows,
  type CatalogSelection,
  catalogRows,
  catalogSelection,
  eligibleGroups,
  groupsOf,
  type PricesByGroup,
  type Selection,
  withMembers,
} from "./group-members.ts";
import { distinctListings, listingBatch } from "./ticket-listings.ts";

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

const groupIds = (candidates: readonly Group[]) =>
  candidates.map((group) => group.id);

const activeMembers = (candidates: readonly Group[]) =>
  getListingsByGroupIds(groupIds(candidates), true);

const selectedGroups = async (candidates: readonly Group[]) =>
  withMembers(candidates, await activeMembers(candidates));

type PublicScope = "all" | "packages";

const visibleGroups = (scope: PublicScope, all: readonly Group[]) =>
  all.filter((group) => !group.hidden && (scope === "all" || group.isPackage));

const visibleGroupQuery = (scope: PublicScope) =>
  from(tables.groups)
    .as("visibleCatalogGroup")
    .where((group) =>
      scope === "all"
        ? equal(group.hidden, 0)
        : [equal(group.hidden, 0), equal(group.isPackage, 1)],
    )
    .values((group) => group.id);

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

const visibleGroupMembersPart = (scope: PublicScope) =>
  activeGroupMembersPart(visibleGroupQuery(scope));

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

const packagePrices = (packages: readonly Group[]) =>
  groupPackagePricesPart(groupIds(packages));

type DirectoryRead<T> = {
  details: T;
  prices: PricesByGroup;
  remaining: ReadonlyMap<number, number>;
};

const settleDirectory = async <T>(
  entries: GroupWithMembers[],
  ids: number[],
  members: ListingWithCount[],
  data: DirectoryRead<T>,
) => {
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

const directoryListingSet = (entries: GroupWithMembers[]) => {
  const packages = entries.filter(({ group }) => group.isPackage);
  const { all: members, ids: packageIds } = listingBatch(allMembers(packages));
  return {
    ids:
      packages.length === entries.length
        ? packageIds
        : listingBatch(allMembers(entries)).ids,
    members,
    packageIds,
    packages,
  };
};

/** A directory needs structural links for regular groups, not a stock check
 * for each parent. Only package members need capacity. */
const directory = async <T>(
  entries: GroupWithMembers[],
  details: PagePart<T>,
  prices?: PricesByGroup,
) => {
  const { ids, members, packageIds, packages } = directoryListingSet(entries);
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
  return settleDirectory(entries, ids, members, data);
};

export const loadGroupDirectory = async <T>(
  scope: PublicScope,
  details: PagePart<T>,
) => {
  const visible = visibleGroupQuery(scope);
  const activeMemberIds = activeGroupListingIdsQuery(visible);
  const batch = await readPage({
    details,
    groups: allGroupRowsPart(),
    links: listingLinksForListingsPart(activeMemberIds),
    members: visibleGroupMembersPart(scope),
    memberships: listingGroups.idsByKeyPart(activeMemberIds),
    prices: groupPackagePricesPart(visibleGroupQuery("packages")),
    remaining: datelessGroupRemainingForGroupMembersPart(visible),
  });
  primeGroupsCache(batch.groups);
  const candidates = visibleGroups(scope, batch.groups);
  const entries = withMembers(
    candidates,
    indexGroupMembers(groupIds(candidates), batch.members),
  );
  const activeIds = batch.members.map(({ member }) => member.id);
  listingGroups.primeLinks(
    new Map(
      activeIds.map((id) => [id, requiredMapValue(batch.memberships, id)]),
    ),
  );
  primeListingLinks(activeIds, batch.links);
  const { ids, members } = directoryListingSet(entries);
  return settleDirectory(entries, ids, members, {
    details: batch.details,
    prices: batch.prices,
    remaining: batch.remaining,
  });
};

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

type CatalogRead<T> = {
  blocked: ReadonlySet<number>;
  details: T;
  pricesByGroup: PricesByGroup;
  stockRows: StockCapacityRows;
};

const finishCatalog = async <T>(
  rows: CatalogRows,
  selection: CatalogSelection,
  data: CatalogRead<T>,
  stockFor: "linked" | "displayed" | "order",
  date: string | null,
) => {
  const entries = await catalogMembers(rows, selection.ids);
  const selected =
    "groups" in rows
      ? selection.known
      : distinctListings([...allMembers(entries), ...rows.listings]);
  const demand =
    stockFor === "linked" && selection.packages.length ? "displayed" : stockFor;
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

/** Cards and direct links use one decision for the union of their listings. */
export const loadCatalog = async <T>(
  rows: CatalogRows,
  details: PagePart<T>,
  stockFor: "linked" | "displayed" | "order" = "displayed",
  date: string | null = null,
) => {
  const selection = catalogSelection(rows);
  const part = combinePageParts(
    {
      blocked: nonStandaloneChildIdsPart(selection.ids),
      details,
      pricesByGroup: packagePrices(selection.packages),
      stockRows: linkedGroupCapacityRowsPart(selection.ids),
    },
    (values) => values,
  );
  const data = await readWithListingLinks({ ids: selection.ids, part });
  return finishCatalog(rows, selection, data, stockFor, date);
};

/** Public catalog pages read their rows, links, details, and capacity together. */
export const loadCatalogFromScope = async <T>(
  scope: PublicScope,
  details: PagePart<T>,
  stockFor: "displayed" | "order" = "displayed",
  date: string | null = null,
  options: {
    selectListings?: (listings: ListingWithCount[]) => ListingWithCount[];
  } = {},
) => {
  const activeIds = activeListingIdsQuery();
  const batch = await readPage({
    blocked: nonStandaloneChildIdsPart(activeIds),
    details,
    groups: allGroupRowsPart(),
    links: listingLinksForListingsPart(activeIds),
    listings: allListingsPart(),
    memberships: listingGroups.idsByKeyPart(activeIds),
    pricesByGroup: groupPackagePricesPart(visibleGroupQuery("packages")),
    stockRows: linkedGroupCapacityRowsPart(activeIds),
  });
  primeGroupsCache(batch.groups);
  primeListingsCache(batch.listings);
  const activeListings = batch.listings.filter((listing) => listing.active);
  const activeListingIds = activeListings.map((listing) => listing.id);
  listingGroups.primeLinks(
    new Map(
      activeListingIds.map((id) => [id, batch.memberships.get(id) ?? []]),
    ),
  );
  primeListingLinks(activeListingIds, batch.links);
  const rows = catalogRows(batch.listings, visibleGroups(scope, batch.groups));
  const selection = catalogSelection(rows);
  const selectedRows = options.selectListings
    ? { ...rows, listings: options.selectListings(rows.listings) }
    : rows;
  const result = await finishCatalog(
    selectedRows,
    selection,
    {
      blocked: batch.blocked,
      details: batch.details,
      pricesByGroup: batch.pricesByGroup,
      stockRows: batch.stockRows,
    },
    stockFor,
    date,
  );
  return { ...result, listings: selectedRows.listings };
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
