import { pageRows, readPage } from "#db/fill-together.ts";
import { groupMembersNeedPrimary, groups } from "#db/groups.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";

/** Hidden and inactive members can still have tickets at the door. */
export const readGroupDoor = (groupId: number) => {
  const members = from(tables.group_listings, { listing: {} })
    .where({ groupId })
    .select(({ listing }) => ({
      id: listing.id,
      purchaseOnly: listing.purchaseOnly,
    }));
  const group = from(tables.groups)
    .where({ id: groupId })
    .pick("name", "scanChecksInAllListings");
  return readPage({
    groups: pageRows(group, groups.needsPrimary),
    members: pageRows(members, groupMembersNeedPrimary),
  });
};
