import {
  buildGroupCountSql,
  cappedMemberships,
  dateToRange,
  groupRunningTotal,
} from "#db/capacity.ts";
import {
  combinePageParts,
  type PagePart,
  pageRows,
  projectPageRows,
  projectPart,
  readPart,
} from "#db/fill-together.ts";
import {
  groupMemberships,
  listingGroups,
} from "#db/groups/table.ts";
import {
  among,
  type Condition,
  type Counted,
  type Expr,
  equal,
  greaterThan,
  inQuery,
  or,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { flatMap, mapById, partition, unique } from "#fp";
import { capacityRuleTypeSql, countsPerDate } from "#shared/capacity-rules.ts";
import { mapDefinedBy, mapMapValues } from "#shared/fp-records.ts";
import { tightestGroupLimit } from "#shared/group-capacity.ts";
import {
  dailyCountsPart,
  getListingGroupMembership,
  useListingById,
} from "./listing.ts";
import { perDayLoads, spanLoadsOf } from "./range.ts";
import type { ListingForGroupLookup } from "./types.ts";

type RemainingMap = Map<number, number>;

type RemainingLookup<Input> = (
  inputs: Input[],
  date?: string | null,
) => Promise<RemainingMap>;

/** Distinct group ids worth a cap lookup. Zero means ungrouped. */
const uniquePositiveGroupIds = (groupIds: number[]): number[] =>
  unique(groupIds.filter((id) => id > 0));

/** The read of the groups among `ids` that carry a cap. */
const cappedGroups = (keep: (group: Node<"groups">) => Condition) =>
  from(tables.groups).where((group) => [
    greaterThan(group.maxAttendees, 0),
    keep(group),
  ]);

const cappedGroupsAmong = (ids: readonly number[]) =>
  cappedGroups((group) => among(group.id, ids));

/** Capped groups with the total spent against them. */
const cappedGroupTotals = (
  rows: ReturnType<typeof cappedGroups> | null,
  total: (group: Node<"groups">) => Expr<Counted>,
) =>
  rows
    ? rows.select((group) => ({
        id: group.id,
        maxAttendees: group.maxAttendees,
        total: total(group),
      }))
    : null;

const listedIds = (listingIds: readonly number[]) =>
  from(tables.listings)
    .where((listing) => among(listing.id, unique([...listingIds])))
    .values((listing) => listing.id);

type ListingIdQuery = ReturnType<typeof listedIds>;

const listingLinkIds = (
  key: (link: Node<"listing_parents">) => Expr<number>,
  value: (link: Node<"listing_parents">) => Expr<number>,
  listingIds: readonly number[],
) =>
  from(tables.listing_parents)
    .where((link) => among(key(link), listingIds))
    .values(value);

const directChildListingIds = (listingIds: readonly number[]) =>
  listingLinkIds(
    (link) => link.parentListingId,
    (link) => link.childListingId,
    listingIds,
  );

const relatedListingIds = (
  listingIds: readonly number[],
  neighbours: readonly ListingIdQuery[],
  also?: (listing: Node<"listings">) => Condition,
) =>
  from(tables.listings)
    .where((listing) => [
      or(
        among(listing.id, listingIds),
        ...neighbours.map((ids) => inQuery(listing.id, ids)),
      ),
      ...(also ? [also(listing)] : []),
    ])
    .values((listing) => listing.id);

const relatedCumulativeListings = (listingIds: readonly number[]) =>
  relatedListingIds(
    listingIds,
    [directChildListingIds(listingIds)],
    (listing) => capacityRuleTypeSql("dateLessCap", listing.listingType),
  );

const groupIdsForListingQuery = (listingQuery: ListingIdQuery) =>
  from(tables.group_listings)
    .where((member) => inQuery(member.listingId, listingQuery))
    .values((member) => member.groupId);

const listingGroupIds = (listingIds: readonly number[]) =>
  groupIdsForListingQuery(listedIds(listingIds));

const cappedGroupsAmongListings = (listingIds: readonly number[]) =>
  listingIds.length > 0
    ? cappedGroups((group) => inQuery(group.id, listingGroupIds(listingIds)))
    : null;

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

const bookedGroups = (ids: number[], date: string | null) =>
  ids.length
    ? cappedGroupTotals(cappedGroupsAmong(ids), groupCountOn(date))
    : null;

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

type CappedGroupTotal = { id: number; maxAttendees: number; total: Counted };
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
): PagePart<StockCapacityRows> => {
  const [members, perDate] = partition(cumulative)(listings);
  const daily = options?.includeDailyTotals
    ? perDate
    : (options?.dailyChildren ?? perDate);
  const memberIds = members.map((member) => member.id);
  const dailyIds = daily.map((member) => member.id);
  const totalIds = options?.includeDailyTotals
    ? [...memberIds, ...dailyIds]
    : memberIds;
  return combinePageParts(
    {
      caps: pageRows<CappedGroupStatic>(
        !options?.includeDailyTotals
          ? cappedGroupStaticForListings(dailyIds)
          : null,
      ),
      totals: pageRows<CappedGroupTotal>(
        cappedGroupTotals(
          cappedGroupsAmongListings(totalIds),
          groupCountOn(null),
        ),
      ),
    },
    (rows) => rows,
  );
};

const spotsLeft = (row: CappedGroupTotal) =>
  Math.max(0, row.maxAttendees - Number(row.total));

const remainingOf = mapById(spotsLeft);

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

/** Remaining capacity for each capped group. */
export const groupRemainingPart = (
  groupIds: number[],
  date: string | null = null,
) =>
  projectPageRows(
    bookedGroups(uniquePositiveGroupIds(groupIds), date),
    remainingOf,
  );

export const getGroupRemainingByGroupId: RemainingLookup<number> = (
  groupIds,
  date,
) => readPart(groupRemainingPart(groupIds, date));

/** Date-less remaining for the capped groups reached from cumulative listings
 * and their direct children, ready to join the listing-link batch. */
export const datelessGroupRemainingForListingsPart = (
  listingIds: readonly number[],
) => {
  const related = relatedCumulativeListings(listingIds);
  const rows = cappedGroupTotals(
    cappedGroups((group) =>
      inQuery(group.id, groupIdsForListingQuery(related)),
    ),
    groupCountOn(null),
  );
  return projectPageRows(rows, remainingOf);
};

/** A member outside the page still takes places from its group. */
const groupDayLoads = (ids: number[], days: string[]) => {
  const cappedIds = cappedGroupsAmong(ids).values((group) => group.id);
  const lines = from(tables.listing_attendees, { listing: {} })
    .as("attendee")
    .join("membership", tables.group_listings, (line) =>
      equal(line.membership.listingId, line.listingId),
    )
    .where((line) => [
      inQuery(line.membership.groupId, cappedIds),
      capacityRuleTypeSql("perDateCap", line.listing.listingType),
    ]);
  return spanLoadsOf(lines, days, (line) => line.membership.groupId);
};

/** Read the fixed total and the daily bookings in the same batch. */
export const groupPerDayPart = (groupIds: number[], days: string[]) =>
  dailyCountsPart(uniquePositiveGroupIds(groupIds), (ids) => {
    const totals = cappedGroupTotals(cappedGroupsAmong(ids), (group) =>
      groupRunningTotal(group.id, "dateLessCap"),
    );
    const parts = {
      caps: pageRows(totals),
      lines: pageRows(groupDayLoads(ids, days)),
    };
    return combinePageParts(parts, ({ caps, lines }) => {
      const byGroup = Map.groupBy(lines, (row) => row.owner_id);
      return mapById(({ id, maxAttendees, total }: CappedGroupTotal) => {
        const places = maxAttendees - Number(total);
        const loads = perDayLoads(byGroup.get(id) ?? [], days);
        return mapMapValues(loads, (booked) => places - booked);
      })(caps);
    });
  });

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

const remainingByListingWith = async (
  listings: readonly ListingForGroupLookup[],
  loadByGroup: (
    candidates: ListingForGroupLookup[],
    membership: ReadonlyMap<number, number[]>,
  ) => Promise<ReadonlyMap<number, number>>,
  keepDated = false,
): Promise<RemainingMap> => {
  const candidates: ListingForGroupLookup[] = keepDated
    ? [...listings]
    : listings.filter(cumulative);
  const membership = await getListingGroupMembership(candidates);
  const byGroup = await loadByGroup(candidates, membership);
  return remainingByListingOverGroups(
    candidates.map((listing) => listing.id),
    membership,
    byGroup,
  );
};

/** Tightest remaining capped-group capacity for each listing when the group
 * totals already came from the same batch as its links. */
export const remainingByListingFromGroups = (
  listings: readonly ListingForGroupLookup[],
  byGroup: ReadonlyMap<number, number>,
): Promise<RemainingMap> =>
  remainingByListingWith(listings, () => Promise.resolve(byGroup));

/** Tightest remaining capped-group capacity for each listing. */
export const getGroupRemainingByListingId: RemainingLookup<
  ListingForGroupLookup
> = (listings, date = null) =>
  remainingByListingWith(
    listings,
    (candidates, membership) =>
      getGroupRemainingByGroupId(groupsOf(membership)(candidates), date),
    date !== null,
  );

const relatedGroupIds = (listingIds: readonly number[]) =>
  groupIdsForListingQuery(
    relatedListingIds(listingIds, [
      directChildListingIds(listingIds),
      listingLinkIds(
        (link) => link.childListingId,
        (link) => link.parentListingId,
        listingIds,
      ),
    ]),
  );

/** Capped group rows for the listings and their direct parent/child neighbours.
 * Callers use this before links load so capacity joins the link batch. */
export const linkedGroupCapacityRowsPart = (
  listingIds: readonly number[],
): PagePart<StockCapacityRows> => {
  const rows =
    listingIds.length > 0
      ? cappedGroupTotals(
          cappedGroups((group) =>
            inQuery(group.id, relatedGroupIds(listingIds)),
          ),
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

export const sharedGroupCapacitiesPart = async (
  listings: ListingForGroupLookup[],
  options?: StockCapacityOptions,
) => {
  const rowsPart = sharedGroupCapacitiesRowsPart(listings, options);
  const membership = await getListingGroupMembership(listings);
  return projectPart(rowsPart, (rows) =>
    stockFromCapacityRows(rows, listings, membership, options),
  );
};

export const getSharedGroupCapacities = async (
  ...args: Parameters<typeof sharedGroupCapacitiesPart>
) => readPart(await sharedGroupCapacitiesPart(...args));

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
