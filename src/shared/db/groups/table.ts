/** The `group_listings` link table: both directions of which listings sit in
 * which groups. A link row means the group holds that listing. Groups read one
 * side, listing records read the other, so the table homes apart from both. */

import { linkTableSide } from "#db/link-table.ts";
import {
  among,
  and,
  type Condition,
  equal,
  inQuery,
  literal,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { requiredMapValue } from "#fp";

/** The listing ids in a group, and the reverse listing-to-groups side. */
export const groupListings = linkTableSide(
  tables.group_listings,
  "groupId",
  "listingId",
);
export const listingGroups = {
  ...linkTableSide(tables.group_listings, "listingId", "groupId"),
  /** Read one of this side's guaranteed batch entries. */
  idsFor: (
    idsByListing: ReadonlyMap<number, number[]>,
    listingId: number,
  ): number[] => requiredMapValue(idsByListing, listingId),
};

/** The read of the groups among `ids` where `also` holds. */
export const groupsAmong = (
  ids: readonly number[],
  also: (group: Node<"groups">) => Condition,
) => from(tables.groups).where((group) => [among(group.id, ids), also(group)]);

/** `group_listings` joined to its `groups`, filtered by `also`. The one shape
 * for a membership read that names its group. */
export const groupMemberships = (
  also: (
    member: Node<"group_listings", { group: Readonly<Record<never, never>> }>,
  ) => Condition[],
) => from(tables.group_listings, { group: {} }).where(also);

const groupListingIdsWhere = (
  condition: (member: Node<"group_listings">) => Condition,
  alias = "groupListing",
) =>
  from(tables.group_listings)
    .as(alias)
    .where(condition)
    .values((member) => member.listingId);

/** The listing ids in one group, as the same-batch subquery attendee reads use. */
export const groupListingIdsQuery = (groupId: number) =>
  groupListingIdsWhere((member) => equal(member.groupId, groupId));

/** The listing ids in any selected group, as a same-batch subquery. */
export const groupListingIdsForGroupsQuery = (groupIds: readonly number[]) =>
  groupListingIdsWhere((member) => among(member.groupId, groupIds));

/** Active listing ids in any selected group, as a same-batch subquery. */
export const activeGroupListingIdsQuery = (groupIds: readonly number[]) => {
  const active = from(tables.listings)
    .as("groupMemberListing")
    .where({ active: literal(1) })
    .values((listing) => listing.id);
  return groupListingIdsWhere(
    (member) =>
      and(among(member.groupId, groupIds), inQuery(member.listingId, active)),
    "groupMemberLink",
  );
};
