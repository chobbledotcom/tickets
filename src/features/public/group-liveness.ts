/** Loads public group members and decides which group booking links work. */

import type { BlindIndex } from "#crypto/sealed.ts";
import {
  datelessGroupTotalsForGroupMembersPart,
  datelessGroupTotalsForListingsPart,
  linkedGroupCapacityRowsPart,
  primeDatelessGroupTotals,
  type StockCapacityRows,
} from "#db/attendees/capacity/groups.ts";
import {
  type LinkedDateCapacityRows,
  linkedDateCapacityRowsPart,
} from "#db/attendees/capacity/snapshot.ts";
import {
  knownPart,
  type PagePart,
  readPage,
  readWhenPresent,
} from "#db/fill-together.ts";
import { activeGroupListingIdsQuery, listingGroups } from "#db/groups/table.ts";
import {
  activeGroupMembersPart,
  categoryGroupListingsPart,
  getListingsByGroupIds,
  groupPackagePricesPart,
  groups,
  indexGroupMembers,
} from "#db/groups.ts";
import { pageImageUrls } from "#db/image-urls.ts";
import { activeListingIdsQuery } from "#db/listing-ids.ts";
import {
  listingEdges,
  listingIdsWithLinks,
  nonStandaloneChildIdsPart,
  primeListingLinks,
} from "#db/listing-parents.ts";
import {
  allListingsPart,
  getListingsWithCountsByIds,
} from "#db/listings/records.ts";
import {
  equal,
  type IdFilter,
  type ValuesStatement,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  categoryGroupsPart,
  categoryListingIdsQuery,
  categoryListingsPart,
  categoryPackageGroupIds,
  visibleCategoryGroupIds,
} from "#features/categories/catalog-db.ts";
import { categoryBySlugIndexPart } from "#features/categories/db.ts";
import { byId, compact, mapNotNullish, unique } from "#fp";
import { mapMapValues } from "#shared/fp/records.ts";
import { isPublicListing } from "#shared/listings/visibility.ts";
import type {
  Category,
  Group,
  GroupListing,
  GroupWithMembers,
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

/** Resolve embedded image shortcodes across a catalog page's intro, items, and footer. */
export const catalogPageImageUrlsPart = (
  listings: readonly { description: string }[],
  groupList: readonly Group[],
  intro: string | null,
) =>
  pageImageUrls([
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
  links: ReadonlyMap<number, { readonly pointedAtBy: readonly number[] }>;
  prices: PricesByGroup;
};

const settleDirectory = async <T>(
  entries: GroupWithMembers[],
  data: DirectoryRead<T>,
) => {
  const { members } = directoryListingSet(entries);
  const parents = mapMapValues(data.links, ({ pointedAtBy }) => pointedAtBy);
  const capacity = await loadPackageCapacity(members);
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
  const data = await readPage({
    details,
    groupMemberships: listingGroups.idsByKeyPart(packageIds),
    links: listingEdges.bothPart(ids),
    prices: prices ? knownPart(prices) : packagePrices(groupsOf(packages)),
    totals: datelessGroupTotalsForListingsPart(packageIds),
  });
  primeDatelessGroupTotals(data.totals, members, data.groupMemberships);
  return settleDirectory(entries, data);
};

export const loadGroupDirectory = async <T>(
  scope: PublicScope,
  details: PagePart<T>,
) => {
  const visible = visibleGroupQuery(scope);
  const activeMemberIds = activeGroupListingIdsQuery(visible);
  const batch = await readPage({
    details,
    groups: groups.allPart(),
    links: listingEdges.bothPart(activeMemberIds),
    members: visibleGroupMembersPart(scope),
    memberships: listingGroups.idsByKeyPart(activeMemberIds),
    prices: groupPackagePricesPart(visibleGroupQuery("packages")),
    totals: datelessGroupTotalsForGroupMembersPart(visible),
  });
  const candidates = visibleGroups(scope, batch.groups);
  const entries = withMembers(
    candidates,
    indexGroupMembers(groupIds(candidates), batch.members),
  );
  const activeListings = batch.members.map(({ member }) => member);
  const activeIds = activeListings.map((listing) => listing.id);
  const memberships = primeListingLinks(
    activeIds,
    batch.memberships,
    batch.links,
  );
  primeDatelessGroupTotals(batch.totals, activeListings, memberships);
  return settleDirectory(entries, batch);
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
  dateRows: LinkedDateCapacityRows | null;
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
    dateRows: data.dateRows,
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
) => {
  const selection = catalogSelection(rows);
  const data = await readPage({
    blocked: nonStandaloneChildIdsPart(selection.ids),
    details,
    edges: listingEdges.bothPart(selection.ids),
    memberships: listingGroups.idsByKeyPart(selection.ids),
    pricesByGroup: packagePrices(selection.packages),
    stockRows: linkedGroupCapacityRowsPart(selection.ids),
  });
  return finishCatalog(
    rows,
    selection,
    { ...data, dateRows: null },
    stockFor,
    null,
  );
};

export type CategoryCatalogScope = {
  readonly category: { readonly slugIndex: BlindIndex };
};

export type CatalogScope = PublicScope | CategoryCatalogScope;

type ScopedCatalogOptions = {
  selectListings?: (listings: ListingWithCount[]) => ListingWithCount[];
};

type ScopedCatalogRun<T> = {
  readonly date: string | null;
  readonly details: (ids: IdFilter, groupIds: IdFilter) => PagePart<T>;
  readonly options: ScopedCatalogOptions;
  readonly stockFor: "displayed" | "order";
};

const catalogBatchParts = <T>(
  ids: ValuesStatement<number>,
  packageGroups: IdFilter,
  details: PagePart<T>,
  date: string | null,
) => ({
  blocked: nonStandaloneChildIdsPart(ids),
  dateRows:
    date === null
      ? knownPart<LinkedDateCapacityRows | null>(null)
      : linkedDateCapacityRowsPart(ids, date),
  details,
  links: listingEdges.bothPart(ids),
  memberships: listingGroups.idsByKeyPart(ids),
  pricesByGroup: groupPackagePricesPart(packageGroups),
  stockRows: linkedGroupCapacityRowsPart(ids),
});

const finishScopedCatalog = async <T>(
  rows: CatalogRows,
  batch: CatalogRead<T> & {
    readonly links: Parameters<typeof listingEdges.primeBothForKeys>[1];
    readonly memberships: Parameters<typeof listingGroups.primeForKeys>[1];
  },
  primeIds: readonly number[],
  run: ScopedCatalogRun<T>,
) => {
  primeListingLinks(primeIds, batch.memberships, batch.links);
  const selection = catalogSelection(rows);
  const selectedRows = run.options.selectListings
    ? { ...rows, listings: run.options.selectListings(rows.listings) }
    : rows;
  const result = await finishCatalog(
    selectedRows,
    selection,
    batch,
    run.stockFor,
    run.date,
  );
  return { ...result, listings: selectedRows.listings };
};

const loadCategoryCatalog = async <T>(
  scope: CategoryCatalogScope,
  run: ScopedCatalogRun<T>,
) => {
  const ids = categoryListingIdsQuery(scope.category);
  const loaded = await readWhenPresent(
    categoryBySlugIndexPart(scope.category.slugIndex),
    {
      ...catalogBatchParts(
        ids,
        categoryPackageGroupIds(scope.category),
        run.details(ids, visibleCategoryGroupIds(scope.category)),
        run.date,
      ),
      groups: categoryGroupsPart(scope.category),
      listings: categoryListingsPart(scope.category),
      members: categoryGroupListingsPart(scope.category),
    },
  );
  if (loaded === null) return null;
  const { primary: category, ...batch } = loaded;
  const active = indexGroupMembers(groupIds(batch.groups), batch.members);
  const groupsWithMembers = withMembers(batch.groups, active);
  const membersById = byId([...active.values()].flat());
  const listings = mapNotNullish(
    (listing: ListingWithCount) => membersById.get(listing.id) ?? listing,
  )(batch.listings).filter(isPublicListing);
  const loadedIds = unique([
    ...batch.members.map(({ member }) => member.id),
    ...batch.listings.map((listing) => listing.id),
  ]);
  const result = await finishScopedCatalog(
    { groups: groupsWithMembers, listings },
    batch,
    loadedIds,
    run,
  );
  return { ...result, category };
};

type ScopedCatalogResult<T> = Awaited<
  ReturnType<typeof finishScopedCatalog<T>>
>;

type ScopedLoadArgs<T> = [
  details: (ids: IdFilter, groupIds: IdFilter) => PagePart<T>,
  stockFor?: "displayed" | "order",
  date?: string | null,
  options?: ScopedCatalogOptions,
];

/** Public catalog pages read their rows, links, details, and capacity together. */
export async function loadCatalogFromScope<T>(
  scope: PublicScope,
  ...args: ScopedLoadArgs<T>
): Promise<ScopedCatalogResult<T>>;
export async function loadCatalogFromScope<T>(
  scope: CategoryCatalogScope,
  ...args: ScopedLoadArgs<T>
): Promise<(ScopedCatalogResult<T> & { readonly category: Category }) | null>;
export async function loadCatalogFromScope<T>(
  scope: CatalogScope,
  details: (ids: IdFilter, groupIds: IdFilter) => PagePart<T>,
  stockFor: "displayed" | "order" = "displayed",
  date: string | null = null,
  options: ScopedCatalogOptions = {},
) {
  const run: ScopedCatalogRun<T> = { date, details, options, stockFor };
  if (typeof scope !== "string") {
    return loadCategoryCatalog(scope, run);
  }
  const activeIds = activeListingIdsQuery();
  const visible = visibleGroupQuery(scope);
  const batch = await readPage({
    ...catalogBatchParts(
      activeIds,
      visibleGroupQuery("packages"),
      details(activeIds, visible),
      date,
    ),
    groups: groups.allPart(),
    listings: allListingsPart(),
  });
  const activeListingIds = batch.listings
    .filter((listing) => listing.active)
    .map((listing) => listing.id);
  return finishScopedCatalog(
    catalogRows(batch.listings, visibleGroups(scope, batch.groups)),
    batch,
    activeListingIds,
    run,
  );
}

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
