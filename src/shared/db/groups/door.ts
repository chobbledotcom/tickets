import { pageRows, readPage } from "#db/fill-together.ts";
import { groupListings } from "#db/groups/table.ts";
import { groups } from "#db/groups.ts";
import { listingReadsNeedPrimary } from "#db/listings/records.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";

const memberPolicies = [groupListings.needsPrimary, listingReadsNeedPrimary];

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
    members: pageRows(members, () => memberPolicies.some((check) => check())),
  });
};
