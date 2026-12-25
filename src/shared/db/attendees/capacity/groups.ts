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
import {
  groupMemberships,
  groupsAmong,
  listingGroups,
} from "#db/groups/table.ts";
import {
  type Counted,
  type Expr,
  equal,
  greaterThan,
  inQuery,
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

/** The groups among `ids` that carry a cap, each with its cap and the total
 *  that already counts against it. */
const cappedGroupTotals = (
  ids: readonly number[],
  total: (group: Node<"groups">) => Expr<Counted>,
) =>
  cappedGroupsAmong(ids).select((group) => ({
    id: group.id,
    maxAttendees: group.maxAttendees,
    total: total(group),
  }));

const groupCountOn = (date: string | null) => {
  const range = date ? dateToRange(date) : null;
  const dayRange = range && { end: range.endAt, start: range.startAt };
  return (group: Node<"groups">) =>
    buildGroupCountSql(dayRange, null, group.id);
};

const bookedGroups = (ids: number[], date: string | null) =>
  ids.length ? cappedGroupTotals(ids, groupCountOn(date)) : null;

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

/** Tightest remaining capped-group capacity for each listing. */
export const getGroupRemainingByListingId: RemainingLookup<
  ListingForGroupLookup
> = async (listings, date = null) => {
  const candidates = date ? listings : listings.filter(cumulative);
  const membership = await getListingGroupMembership(candidates);
  const groupMap = await getGroupRemainingByGroupId(
    groupsOf(membership)(candidates),
    date,
  );
  return remainingByListingOverGroups(
    candidates.map((listing) => listing.id),
    membership,
    groupMap,
  );
};

/** A daily child needs the fixed cap, not the sum of sales on every date.
 * The order ledger without a date also needs totals for daily groups. */
export const getSharedGroupCapacities = async (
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
  const { totals, caps } = await readPage({
    caps: pageRows(
      !options?.includeDailyTotals && daily.length
        ? cappedGroupsAmong(daily).pick("id", "maxAttendees")
        : null,
    ),
    totals: pageRows(bookedGroups(withTotals, null)),
  });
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
};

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
