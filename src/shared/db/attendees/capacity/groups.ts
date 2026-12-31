import {
  buildGroupCountSql,
  cappedMemberships,
  dateToRange,
} from "#db/capacity.ts";
import {
  combinePageParts,
  fillRows,
  type PagePart,
  pageRows,
  projectPageRows,
  readPart,
} from "#db/fill-together.ts";
import { groupMemberships, listingGroups } from "#db/groups/table.ts";
import { readRows } from "#db/read.ts";
import {
  among,
  equal,
  greaterThan,
  hasIdsToRead,
  type IdFilter,
  inQuery,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { compact, flatMap, identity, mapById, partition, unique } from "#fp";
import { registerTableInvalidation } from "#shared/cache/registry.ts";
import { tightestGroupLimit } from "#shared/capacity/group.ts";
import { countsPerDate } from "#shared/capacity/rules.ts";
import { mapDefinedBy } from "#shared/fp/records.ts";
import { requestBatchCache } from "#shared/request/cache.ts";
import {
  type CappedGroupTotal,
  cappedGroups,
  cappedGroupTotals,
  cappedGroupTotalsQuery,
  groupIdsForListingQuery,
  remainingOf,
  spotsLeft,
} from "./capped-groups.ts";
import { getListingGroupMembership, useListingById } from "./listing.ts";
import {
  cappedGroupsAmongListings,
  directChildListingIds,
  listingLinkIds,
  relatedListingIds,
} from "./listing-groups.ts";
import type { ListingForGroupLookup } from "./types.ts";

type RemainingMap = Map<number, number>;

type RemainingLookup<Input> = (
  inputs: Input[],
  date?: string | null,
) => Promise<RemainingMap>;

/** Distinct group ids worth a cap lookup. Zero means ungrouped. */
const uniquePositiveGroupIds = (groupIds: number[]): number[] =>
  unique(groupIds.filter((id) => id > 0));

const cappedGroupsAmong = (ids: readonly number[]) =>
  cappedGroups((group) => among(group.id, ids));

const cappedGroupStaticForListings = (listingIds: readonly number[]) => {
  const rows = cappedGroupsAmongListings(listingIds);
  return rows ? rows.pick("id", "maxAttendees") : null;
};

const groupCountOn = (date: string | null) => {
  const range = date ? dateToRange(date) : null;
  const dayRange = range && { end: range.endAt, start: range.startAt };
  return (group: Node<"groups">) =>
    buildGroupCountSql(dayRange, null, group.id);
};

const datelessTotalsQuery = (ids: readonly number[]) =>
  cappedGroupTotalsQuery(cappedGroupsAmong(ids), groupCountOn(null));

const datelessTotalsByIds = (
  ids: readonly number[],
  rows: readonly CappedGroupTotal[],
): Map<number, CappedGroupTotal | null> => {
  const byGroupId = mapById(identity<CappedGroupTotal>)(rows);
  return mapDefinedBy(
    ids,
    (id) => id,
    (id) => byGroupId.get(id) ?? null,
  );
};

const datelessTotalsCache = requestBatchCache<CappedGroupTotal | null>(
  async (ids) =>
    datelessTotalsByIds(ids, await readRows(datelessTotalsQuery(ids))),
);
registerTableInvalidation(
  ["groups", "group_listings", "listings", "listing_attendees", "transfers"],
  datelessTotalsCache.invalidate,
);

/** Cached date-less capped-group totals, reading only unseen group ids. */
const datelessTotalsPart = (
  groupIds: readonly number[],
): PagePart<CappedGroupTotal[]> => {
  const ids = uniquePositiveGroupIds([...groupIds]);
  const plan = datelessTotalsCache.planBatch(ids);
  const rows = async () => compact([...(await plan.result()).values()]);
  if (plan.cached) return { reads: [], rows };
  return {
    reads: [
      fillRows(
        datelessTotalsQuery(plan.missing),
        (loaded) => plan.prime(datelessTotalsByIds(plan.missing, loaded)),
        datelessTotalsCache.needsPrimary,
      ),
    ],
    rows,
  };
};

/** Remember date-less totals already read by a page batch. Uncapped groups of
 * covered cumulative listings are cached as null so later reads skip them. */
export const primeDatelessGroupTotals = (
  rows: readonly CappedGroupTotal[],
  listings: readonly ListingForGroupLookup[],
  membership: ReadonlyMap<number, number[]>,
): void => {
  const coveredIds = uniquePositiveGroupIds([
    ...groupsOf(membership)(listings.filter(cumulative)),
    ...rows.map((row) => row.id),
  ]);
  datelessTotalsCache.prime(datelessTotalsByIds(coveredIds, rows));
};

/** Capped-group totals for the children of one daily parent, read with the
 * parent's link and holiday batch. The count reads the same running total as
 * `bookedGroups`, but the group ids come from the child edges instead of a
 * membership read. */
export const childGroupRemainingPart = (parentId: number) =>
  projectPageRows(
    cappedMembershipsOfChildren(parentId)
      .groupBy((member) => [member.group.id])
      .select((member) => ({
        id: member.group.id,
        maxAttendees: member.group.maxAttendees,
        total: buildGroupCountSql(null, null, member.group.id),
      })),
    remainingOf,
  );

/** The capped groups of a daily parent's children, joined through the child
 * edges. The QR child-capacity read asks for their totals. */
const cappedMembershipsOfChildren = (parentId: number) =>
  groupMemberships((member) => [
    inQuery(
      member.listingId,
      from(tables.listing_parents)
        .where((edge) => equal(edge.parentListingId, parentId))
        .values((edge) => edge.childListingId),
    ),
    greaterThan(member.group.maxAttendees, 0),
  ]);

type CappedGroupStatic = { id: number; maxAttendees: number };

export type StockCapacityRows = {
  caps: CappedGroupStatic[];
  totals: CappedGroupTotal[];
};

export type StockCapacityOptions = {
  dailyChildren: ListingForGroupLookup[];
  includeDailyTotals: boolean;
};

/** Raw capacity rows for a set of listings, independent of membership. */
export const sharedGroupCapacitiesRowsPart = (
  listings: ListingForGroupLookup[],
  options?: StockCapacityOptions,
  membership?: ReadonlyMap<number, number[]>,
): PagePart<StockCapacityRows> => {
  const [members, perDate] = partition(cumulative)(listings);
  const daily = options?.includeDailyTotals
    ? perDate
    : (options?.dailyChildren ?? perDate);
  const dailyIds = daily.map((member) => member.id);
  const totalListings = options?.includeDailyTotals
    ? [...members, ...daily]
    : members;
  const totals = membership
    ? datelessTotalsPart(groupsOf(membership)(totalListings))
    : pageRows<CappedGroupTotal>(
        cappedGroupTotals(
          cappedGroupsAmongListings(totalListings.map((member) => member.id)),
          groupCountOn(null),
        ),
      );
  return combinePageParts(
    {
      caps: pageRows<CappedGroupStatic>(
        !options?.includeDailyTotals
          ? cappedGroupStaticForListings(dailyIds)
          : null,
      ),
      totals,
    },
    (rows) => rows,
  );
};

/** The group with the fewest places left. The lowest id wins a tie. */
export const listingGroupPart = (listingId: number, date: string | null) => {
  const count = groupCountOn(date);
  const groups = cappedMemberships(listingId)
    .sortedBy("groupId")
    .select(({ group }) => ({
      id: group.id,
      maxAttendees: group.maxAttendees,
      name: group.name,
      total: count(group),
    }));
  return projectPageRows(groups, (rows) => {
    if (!rows.length) return;
    const group = rows.reduce((best, row) =>
      spotsLeft(row) < spotsLeft(best) ? row : best,
    );
    return { attendeeCount: group.maxAttendees - spotsLeft(group), group };
  });
};

export const getGroupRemainingByGroupId: RemainingLookup<number> = async (
  groupIds,
  date = null,
) => {
  const ids = uniquePositiveGroupIds(groupIds);
  if (ids.length === 0) return new Map();
  if (date !== null) {
    return readPart(
      projectPageRows(
        cappedGroupTotalsQuery(cappedGroupsAmong(ids), groupCountOn(date)),
        remainingOf,
      ),
    );
  }
  return remainingOf(
    compact([...(await datelessTotalsCache.getMany(ids)).values()]),
  );
};

export {
  datelessGroupRemainingForListingsPart,
  datelessGroupTotalsForGroupMembersPart,
  datelessGroupTotalsForListingsPart,
  groupPerDayForListingsPart,
} from "./listing-groups.ts";

const cumulative = (member: ListingForGroupLookup) =>
  !countsPerDate(member.listingType);

const groupsOf = (membership: ReadonlyMap<number, number[]>) =>
  flatMap((member: ListingForGroupLookup) =>
    listingGroups.idsFor(membership, member.id),
  );

/** Date-less remaining for capped groups reached from cumulative listings. */
export const getDatelessGroupRemaining = (
  members: readonly ListingForGroupLookup[],
  membership: ReadonlyMap<number, number[]>,
): Promise<RemainingMap> =>
  getGroupRemainingByGroupId(groupsOf(membership)(members.filter(cumulative)));

/** Tightest capped-group value for each listing. */
export const remainingByListingOverGroups = (
  listingIds: readonly number[],
  membership: ReadonlyMap<number, number[]>,
  byGroup: ReadonlyMap<number, number>,
): RemainingMap =>
  mapDefinedBy(
    listingIds,
    (id) => id,
    (id) => tightestGroupLimit(listingGroups.idsFor(membership, id), byGroup),
  );

/** Tightest remaining capped-group capacity for each listing. */
export const getGroupRemainingByListingId: RemainingLookup<
  ListingForGroupLookup
> = async (listings, date = null) => {
  const candidates: ListingForGroupLookup[] =
    date !== null ? [...listings] : listings.filter(cumulative);
  const membership = await getListingGroupMembership(candidates);
  const byGroup = await getGroupRemainingByGroupId(
    groupsOf(membership)(candidates),
    date,
  );
  return remainingByListingOverGroups(
    candidates.map((listing) => listing.id),
    membership,
    byGroup,
  );
};

/** Listing ids covering `listingIds` and their direct parent/child neighbours. */
export const relatedListings = (listingIds: IdFilter) =>
  relatedListingIds(listingIds, [
    directChildListingIds(listingIds),
    listingLinkIds(
      (link) => link.childListingId,
      (link) => link.parentListingId,
      listingIds,
    ),
  ]);

/** Group ids reached from `listingIds` and their direct parent/child neighbours. */
const relatedGroupIds = (listingIds: IdFilter) =>
  groupIdsForListingQuery(relatedListings(listingIds));

/** Capped group rows for the listings and their direct parent/child neighbours.
 * Callers use this before links load so capacity joins the link batch. */
export const linkedGroupCapacityRowsPart = (
  listingIds: IdFilter,
): PagePart<StockCapacityRows> => {
  const rows = hasIdsToRead(listingIds)
    ? cappedGroupTotals(
        cappedGroups((group) => inQuery(group.id, relatedGroupIds(listingIds))),
        groupCountOn(null),
      )
    : null;
  return combinePageParts(
    {
      caps: pageRows<CappedGroupStatic>(null),
      totals: pageRows<CappedGroupTotal>(rows),
    },
    (values) => values,
  );
};

/** Turn raw group rows into the capacity view for the calling listings. */
export const stockFromCapacityRows = (
  rows: StockCapacityRows,
  listings: readonly ListingForGroupLookup[],
  membership: ReadonlyMap<number, number[]>,
  options?: StockCapacityOptions,
) => {
  const [members, perDate] = partition(cumulative)(listings);
  const dailyListings = options?.includeDailyTotals
    ? perDate
    : (options?.dailyChildren ?? perDate);
  const counted = uniquePositiveGroupIds(groupsOf(membership)(members));
  const countedIds = new Set(counted);
  const daily = uniquePositiveGroupIds(
    groupsOf(membership)(dailyListings),
  ).filter((id) => !countedIds.has(id));
  const staticIds = new Set([...countedIds, ...daily]);
  const staticTotals = rows.totals.filter(({ id }) => staticIds.has(id));
  const totals = options?.includeDailyTotals
    ? staticTotals
    : rows.totals.filter(({ id }) => countedIds.has(id));
  const caps = rows.caps.filter(({ id }) => daily.includes(id));
  const allRemaining = remainingOf(totals);
  const remaining =
    options?.includeDailyTotals && daily.length
      ? remainingOf(totals.filter(({ id }) => countedIds.has(id)))
      : allRemaining;
  return {
    allRemaining,
    ownRemaining: remainingByListingOverGroups(
      members.map((member) => member.id),
      membership,
      remaining,
    ),
    remaining,
    staticCap: new Map(
      [...staticTotals, ...caps].map(({ id, maxAttendees }) => [
        id,
        maxAttendees,
      ]),
    ),
  };
};

export type SharedGroupCapacities = ReturnType<typeof stockFromCapacityRows>;

/** Remaining group capacity for one listing, or undefined when no cap applies
 * or the listing does not exist. */
export const getGroupRemainingForListing = async (
  listingOrId: ListingForGroupLookup | number,
  date: string | null = null,
): Promise<number | undefined> => {
  const lookup = (listing: ListingForGroupLookup): Promise<RemainingMap> =>
    getGroupRemainingByListingId([listing], date);
  return typeof listingOrId === "number"
    ? useListingById(listingOrId, undefined, async (listing) =>
        (await lookup(listing)).get(listingOrId),
      )
    : (await lookup(listingOrId)).get(listingOrId.id);
};
