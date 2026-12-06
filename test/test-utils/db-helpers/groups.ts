import { assignListingsToGroup } from "#db/groups/membership/package-writes.ts";
import { listingGroups } from "#db/groups/table.ts";
import { listingChildren } from "#db/listing-parents.ts";
import type { GroupInput } from "#shared/records/group-fields.ts";
import type { TestListingOverrides } from "#test-utils/factories.ts";
import type { Group, ListingWithCount } from "#types";
import { createTestListing } from "./listings.ts";
import { doAuthenticatedFormRequest } from "./request.ts";

/** The ids of the groups one listing belongs to, ascending. */
export const listingGroupIdsOf = async (listingId: number): Promise<number[]> =>
  [...(await listingGroups.getIds(listingId))].toSorted((a, b) => a - b);

/** A group with each named listing linked to it, in name order. */
export const createGroupWithListings = async (
  groupName: string,
  listingNames: [string, ...string[]],
): Promise<{ group: Group; listings: { id: number; name: string }[] }> => {
  const group = await createTestGroup({ name: groupName });
  const listings = [] as { id: number; name: string }[];
  for (const name of listingNames) {
    listings.push(await createTestListing({ name }));
  }
  await assignListingsToGroup(
    listings.map((listing) => listing.id),
    group.id,
  );
  return { group, listings };
};

export const createTestGroup = async (
  overrides: Partial<Omit<GroupInput, "slugIndex">> = {},
): Promise<Group> => {
  const input = {
    description: overrides.description ?? "",
    hidden: overrides.hidden ?? false,
    isPackage: overrides.isPackage ?? false,
    maxAttendees: overrides.maxAttendees ?? 0,
    name: overrides.name ?? "Test Group",
    scanChecksInAllListings: overrides.scanChecksInAllListings ?? false,
    showHiddenListings: overrides.showHiddenListings ?? true,
    termsAndConditions: overrides.termsAndConditions ?? "",
  };

  const group = await doAuthenticatedFormRequest(
    "/admin/groups",
    {
      description: input.description,
      maxAttendees: String(input.maxAttendees),
      name: input.name,
      termsAndConditions: input.termsAndConditions,
      ...(input.hidden ? { hidden: "1" } : {}),
      ...(input.isPackage ? { isPackage: "1" } : {}),
      ...(input.scanChecksInAllListings
        ? { scanChecksInAllListings: "1" }
        : {}),
      ...(input.showHiddenListings ? { showHiddenListings: "1" } : {}),
    },
    async () => {
      const { groups } = await import("#db/groups.ts");
      const all = await groups.getAll();
      return all[all.length - 1] as Group;
    },
    "create group",
  );

  if (overrides.slug) {
    return updateTestGroup(group.id, {
      description: group.description,
      hidden: group.hidden,
      maxAttendees: group.maxAttendees,
      name: group.name,
      showHiddenListings: group.showHiddenListings,
      slug: overrides.slug,
      termsAndConditions: group.termsAndConditions,
    });
  }

  return group;
};

/** Create a package that hides member names on its own buyer surfaces.
 *  `fields` sets the other group fields, such as the slug. */
export const createHiddenPackageGroup = async (
  name = "Bundle",
  fields: Partial<Omit<GroupInput, "slugIndex">> = {},
): Promise<Group> => {
  const group = await createTestGroup({ ...fields, isPackage: true, name });
  const { records } = await import("#db/record-table.ts");
  // Return the updated row. The object from before the update still says the
  // package shows its members, so a caller reading the flag reads a stale one.
  return (await records.groups.update(group.id, {
    hidePackageListings: true,
  })) as Group;
};

/** A package group with one member listing. */
export const createPackageWithMember = async (
  name: string,
  memberFields: TestListingOverrides = {},
): Promise<{ group: Group; member: ListingWithCount }> => {
  const group = await createTestGroup({ isPackage: true, name });
  const member = await createTestListing({
    ...memberFields,
    groupId: group.id,
  });
  return { group, member };
};

/** A group whose one member is the child of a listing outside the group. */
export const createGroupOfOneChild = async (names: {
  child: string;
  group: string;
  parent: string;
}): Promise<Group> => {
  const group = await createTestGroup({ name: names.group });
  const parent = await createTestListing({ name: names.parent });
  const child = await createTestListing({
    groupId: group.id,
    name: names.child,
  });
  await listingChildren.setIds(parent.id, [child.id]);
  return group;
};

export const updateTestGroup = async (
  groupId: number,
  updates: Partial<Omit<GroupInput, "slugIndex">>,
): Promise<Group> => {
  const { getGroupById } = await import("#db/groups.ts");
  const existing = (await getGroupById(groupId)) as Group;

  const hidden = updates.hidden ?? existing.hidden;
  const isPackage = updates.isPackage ?? existing.isPackage;
  const scanChecksInAllListings =
    updates.scanChecksInAllListings ?? existing.scanChecksInAllListings;
  const showHiddenListings =
    updates.showHiddenListings ?? existing.showHiddenListings;
  return doAuthenticatedFormRequest(
    `/admin/groups/${groupId}/edit`,
    {
      description: updates.description ?? existing.description,
      maxAttendees: String(updates.maxAttendees ?? existing.maxAttendees),
      name: updates.name ?? existing.name,
      slug: updates.slug ?? existing.slug,
      termsAndConditions:
        updates.termsAndConditions ?? existing.termsAndConditions,
      ...(hidden ? { hidden: "1" } : {}),
      ...(isPackage ? { isPackage: "1" } : {}),
      ...(scanChecksInAllListings ? { scanChecksInAllListings: "1" } : {}),
      ...(showHiddenListings ? { showHiddenListings: "1" } : {}),
    },
    async () => {
      const updated = await getGroupById(groupId);
      return updated as Group;
    },
    "update group",
  );
};

export const deleteTestGroup = async (groupId: number): Promise<void> => {
  const { getGroupById } = await import("#db/groups.ts");
  const existing = (await getGroupById(groupId)) as Group;

  return doAuthenticatedFormRequest(
    `/admin/groups/${groupId}/delete`,
    { confirmIdentifier: existing.name },
    async () => {},
    "delete group",
  );
};

/** A group's package price overrides as a listing-id → price map, keeping only
 * the listings that carry an override (a non-null price, including a free 0). */
export const getTestPackagePrices = async (
  groupId: number,
): Promise<Map<number, number>> => {
  const { getGroupPackagePrices } = await import("#db/groups.ts");
  const { packageMemberMaps } = await import("#db/groups/statements.ts");
  return packageMemberMaps(await getGroupPackagePrices(groupId)).prices;
};

/** Two roomy listings whose shared group has one place left in total. Each
 * fits alone, so only a check that counts an order's own lines together can
 * tell the second line tips the limit. */
export const createTwoListingsSharingOnePlace = async (
  kind: "daily" | "standard" = "standard",
): Promise<{
  first: { id: number };
  second: { id: number };
}> => {
  const shared = await createTestGroup({ maxAttendees: 1 });
  const { createDailyTestListing, createTestListing } = await import(
    "./listings.ts"
  );
  const create = (): Promise<{ id: number }> =>
    kind === "daily"
      ? createDailyTestListing({ groupId: shared.id, maxAttendees: 10 })
      : createTestListing({ groupId: shared.id, maxAttendees: 10 });
  return { first: await create(), second: await create() };
};

export type SoldPackageMember = {
  attendeeId: number;
  group: Group;
  member: { id: number; maxAttendees: number; name: string; slug: string };
};

/** Create one sold package member. The flag controls its package-path name. */
export const createSoldPackageMember = async (
  name: string,
  hidden: boolean,
): Promise<SoldPackageMember> => {
  const group = hidden
    ? await createHiddenPackageGroup(name)
    : await createTestGroup({ isPackage: true, name });
  const { createTestListing } = await import("./listings.ts");
  const member = await createTestListing({
    groupId: group.id,
    maxAttendees: 10,
    name: `${name} member`,
  });
  const { createTestAttendeeDirect } = await import("./attendees.ts");
  const { attendee } = await createTestAttendeeDirect(
    member.id,
    `${name} buyer`,
    `${name.toLowerCase().replace(/\s+/g, "-")}@example.com`,
    1,
    "",
    "",
    "",
    group.id,
  );
  return { attendeeId: attendee.id, group, member };
};
