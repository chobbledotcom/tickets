import { buildPagePackage } from "#booking/page-packages.ts";
import { assignListingsToGroup } from "#db/groups/membership/package-writes.ts";
import { listingGroups } from "#db/groups/table.ts";
import {
  getGroupById,
  getGroupPackagePrices,
  groups,
  packageMemberPricingPart,
  packagePathsPart,
} from "#db/groups.ts";
import { listingChildren } from "#db/listing-parents.ts";
import type { GroupInput } from "#features/groups/fields.ts";
import { requiredMapValue } from "#fp";
import type { TestListingOverrides } from "#test-utils/factories.ts";
import { readTestPart } from "#test-utils/record-queries.ts";
import type { Group, ListingWithCount } from "#types";
import { createTestListing } from "./listings.ts";
import {
  checkboxFlags,
  createRecordFormActions,
  doAuthenticatedFormRequest,
  lastRecordOf,
} from "./request.ts";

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
      ...checkboxFlags({
        hidden: input.hidden,
        isPackage: input.isPackage,
        scanChecksInAllListings: input.scanChecksInAllListings,
        showHiddenListings: input.showHiddenListings,
      }),
    },
    lastRecordOf(() => groups.getAll()),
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

export const loadPackagePaths = () => readTestPart(packagePathsPart());

export const testPackagePrices = async (group: Group) =>
  requiredMapValue(
    await readTestPart(packageMemberPricingPart([group.id])),
    group.id,
  );

export const testPagePackage = async (group: Group, listingIds: number[]) =>
  buildPagePackage(group, listingIds, await testPackagePrices(group));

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

/** A group holding exactly one listing. The membership is written through the
 *  listing create path, so a test that changes the set starts from a stored
 *  row. */
export const createGroupWithMember = async (
  groupName: string,
  listingName: string,
): Promise<{ group: Group; listing: ListingWithCount }> => {
  const group = await createTestGroup({ name: groupName });
  const listing = await createTestListing({
    groupIds: [group.id],
    name: listingName,
  });
  return { group, listing };
};

/** A hidden package group plus a parent and a child listing. The rows carry no
 *  edge and no membership: the caller links them the way its case needs. */
export const createHiddenPackagePair = async (
  groupName: string,
  parentName: string,
  childName: string,
): Promise<{
  child: ListingWithCount;
  group: Group;
  parent: ListingWithCount;
}> => {
  const group = await createHiddenPackageGroup(groupName);
  const parent = await createTestListing({ name: parentName });
  const child = await createTestListing({ name: childName });
  return { child, group, parent };
};

export const { remove: deleteTestGroup, update: updateTestGroup } =
  createRecordFormActions<Group, Partial<Omit<GroupInput, "slugIndex">>>({
    basePath: "/admin/groups",
    flags: [
      "hidden",
      "isPackage",
      "scanChecksInAllListings",
      "showHiddenListings",
    ],
    label: "group",
    load: getGroupById,
    text: ["description", "maxAttendees", "name", "slug", "termsAndConditions"],
  });

/** A group's package price overrides as a listing-id → price map, keeping only
 * the listings that carry an override (a non-null price, including a free 0). */
export const getTestPackagePrices = async (
  groupId: number,
): Promise<Map<number, number>> => {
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
