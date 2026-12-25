import {
  buildGroupCountSql,
  cappedMemberships,
  dateToRange,
  groupRunningTotal,
} from "#db/capacity.ts";
import {
  combinePageParts,
  pageRows,
  projectPageRows,
  readPage,
  readPart,
} from "#db/fill-together.ts";
import { groupsAmong, listingGroups } from "#db/groups/table.ts";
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
import { fieldById, flatMap, mapById, partition, unique } from "#fp";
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
const cappedGroupsAmong = (ids: readonly number[]) =>
  groupsAmong(ids, (group) => greaterThan(group.maxAttendees, 0));

/** Capped groups that pass `keep`, each with the total spent against it. */
const cappedGroupRows = (
  keep: (group: Node<"groups">) => Condition,
  total: (group: Node<"groups">) => Expr<Counted>,
) =>
  from(tables.groups)
    .where((group) => [greaterThan(group.maxAttendees, 0), keep(group)])
    .select((group) => ({
      id: group.id,
      maxAttendees: group.maxAttendees,
      total: total(group),
    }));

const cappedGroupTotals = (
  ids: readonly number[],
  total: (group: Node<"groups">) => Expr<Counted>,
) => cappedGroupRows((group) => among(group.id, ids), total);

const groupCountOn = (date: string | null) => {
  const range = date ? dateToRange(date) : null;
  const dayRange = range && { end: range.endAt, start: range.startAt };
  return (group: Node<"groups">) =>
    buildGroupCountSql(dayRange, null, group.id);
};

const bookedGroups = (ids: number[], date: string | null) =>
  ids.length ? cappedGroupTotals(ids, groupCountOn(date)) : null;

type CappedGroupTotal = { id: number; maxAttendees: number; total: Counted };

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

const directChildListingIds = (listingIds: readonly number[]) =>
  from(tables.listing_parents)
    .where((link) => among(link.parentListingId, listingIds))
    .values((link) => link.childListingId);

const relatedCumulativeListings = (listingIds: readonly number[]) => {
  const children = directChildListingIds(listingIds);
  return from(tables.listings)
    .where((listing) => [
      or(among(listing.id, listingIds), inQuery(listing.id, children)),
      capacityRuleTypeSql("dateLessCap", listing.listingType),
    ])
    .values((listing) => listing.id);
};

/** Date-less remaining for the capped groups reached from cumulative listings
 * and their direct children, ready to join the listing-link batch. */
export const datelessGroupRemainingForListingsPart = (
  listingIds: readonly number[],
) => {
  const related = relatedCumulativeListings(listingIds);
  const rows = cappedGroupRows(
    (group) =>
      inQuery(
        group.id,
        from(tables.group_listings)
          .where((member) => inQuery(member.listingId, related))
          .values((member) => member.groupId),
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
    const totals = cappedGroupTotals(ids, (group) =>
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

/** A daily child needs the fixed cap, not the sum of sales on every date.
 * The order ledger without a date also needs totals for daily groups. */
export const sharedGroupCapacitiesPart = async (
  listings: ListingForGroupLookup[],
  options?: {
    membership: ReadonlyMap<number, number[]>;
    dailyChildren: ListingForGroupLookup[];
    includeDailyTotals: boolean;
  },
) => {
  const membership =
    options?.membership ?? (await getListingGroupMembership(listings));
  const [members, perDate] = partition(cumulative)(listings);
  const groupIds = groupsOf(membership);
  const counted = uniquePositiveGroupIds(groupIds(members));
  const countedIds = new Set(counted);
  const daily = uniquePositiveGroupIds(
    groupIds(
      options?.includeDailyTotals
        ? perDate
        : (options?.dailyChildren ?? perDate),
    ),
  ).filter((id) => !countedIds.has(id));
  const withTotals = options?.includeDailyTotals
    ? [...counted, ...daily]
    : counted;
  return combinePageParts(
    {
      caps: pageRows(
        !options?.includeDailyTotals && daily.length
          ? cappedGroupsAmong(daily).pick("id", "maxAttendees")
          : null,
      ),
      totals: pageRows(bookedGroups(withTotals, null)),
    },
    ({ caps, totals }) => {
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
        staticCap: fieldById("maxAttendees")([...totals, ...caps]),
      };
    },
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
