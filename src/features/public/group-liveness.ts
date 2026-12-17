/** Loads public group members and decides which group booking links work. */

import { buildBookingTree } from "#booking/build-tree.ts";
import { buildTicketListing, type TicketListing } from "#booking/model.ts";
import {
  packageBundleLimit,
  packageLimitInfo,
  treePackageBundleMinimum,
} from "#booking/package-cap.ts";
import {
  getDatelessGroupRemaining,
  remainingByListingOverGroups,
} from "#db/attendees/capacity/groups.ts";
import { packageMemberMaps } from "#db/groups/statements.ts";
import { listingGroups } from "#db/groups/table.ts";
import {
  getGroupPackagePricesByGroupIds,
  getListingsByGroupIds,
  groups,
} from "#db/groups.ts";
import { addPageImageUrls } from "#db/image-urls.ts";
import { getGroupCardImages } from "#db/images.ts";
import {
  hydrateListingLinks,
  listingChildren,
  listingIdsWithLinks,
  listingParents,
} from "#db/listing-parents.ts";
import { settingsRead } from "#db/settings/read.ts";
import { partition, requiredMapValue, uniqueBy } from "#fp";
import { isRegistrationClosed } from "#routes/format.ts";
import type {
  Group,
  GroupWithMembers,
  ItemImageColumns,
  ListingWithCount,
} from "#types";
import { mappedChildrenByParentId } from "./child-listings.ts";
import {
  classifyForDiscovery,
  type DiscoveryClassification,
} from "./discovery.ts";

type MembersByGroup = ReadonlyMap<number, readonly ListingWithCount[]>;

type PublicGroupSummary = Pick<Group, "description" | "name" | "slug">;

const publicGroupSummary = ({
  group,
}: GroupWithMembers): PublicGroupSummary => ({
  description: group.description,
  name: group.name,
  slug: group.slug,
});

/** Public JSON summary for one listed group or package, with its booking URL. */
export const publicGroupListItem = (
  loaded: GroupWithMembers,
): PublicGroupSummary & { url: string } => ({
  ...publicGroupSummary(loaded),
  url: `/ticket/${loaded.group.slug}`,
});

/** Batch-load first images for public group cards when card display mode is on. */
export const loadGroupCardImages = (
  galleryView: boolean,
  groupList: readonly Group[],
): Promise<Map<number, ItemImageColumns> | undefined> =>
  galleryView
    ? getGroupCardImages(groupList.map((group) => group.id))
    : Promise.resolve(undefined);

/** Resolve embedded image shortcodes across a catalog page's intro, items, and footer. */
export const addCatalogPageImageUrls = (
  listings: readonly { description: string }[],
  groupList: readonly Group[],
  intro: string | null,
): Promise<void> =>
  addPageImageUrls([
    intro,
    ...listings.map((item) => item.description),
    ...groupList.map((group) => group.description),
    settingsRead.siteFooter,
  ]);

type LoadGroupMembers = (
  groupList: readonly Group[],
) => Promise<Map<number, ListingWithCount[]>>;

const membersOf = (
  group: Group,
  membersByGroup: MembersByGroup,
): readonly ListingWithCount[] => requiredMapValue(membersByGroup, group.id);

const activeMembersByGroup: LoadGroupMembers = (groupList) =>
  getListingsByGroupIds(
    groupList.map((group) => group.id),
    true,
  );

/** Whether `member` appears on this group's public booking page. A package is
 * one product built from every member, so a hidden member stays in the bundle.
 * A regular group offers a hidden member only when it ticked the group's
 * "Show hidden listings" box. */
const buyerSeesMember = (group: Group, member: ListingWithCount): boolean =>
  group.isPackage || group.showHiddenListings || !member.hidden;

/** Each group's active members as its public booking page shows them. */
const publicMembersByGroup: LoadGroupMembers = async (groupList) => {
  const membersByGroup = await activeMembersByGroup(groupList);
  return new Map(
    groupList.map((group) => [
      group.id,
      membersOf(group, membersByGroup).filter((member) =>
        buyerSeesMember(group, member),
      ),
    ]),
  );
};

const groupKinds = partition((group: Group) => group.isPackage);

const uniqueMembersFor = (
  groupList: readonly Group[],
  membersByGroup: MembersByGroup,
): ListingWithCount[] =>
  uniqueBy((member: ListingWithCount) => member.id)(
    groupList.flatMap((group) => membersOf(group, membersByGroup)),
  );

/** Buyer-visible active members of several groups, loaded in a bounded number
 * of reads rather than one query per group. */
export const getVisibleGroupMembersByGroupIds: LoadGroupMembers =
  publicMembersByGroup;

/** Load one group's buyer-visible active members through the batch path. */
export const getVisibleGroupMembers = async (
  group: Group,
): Promise<ListingWithCount[]> =>
  membersOf(group, await getVisibleGroupMembersByGroupIds([group])).slice();

const NO_BLOCKED_MEMBERS: ReadonlySet<number> = new Set();

/** Shows every complete package whose whole bundle still fits. Member prices,
 * children, memberships, and capacity load once for the full package set. Each
 * package then runs the same booking-tree limit over its own members. */
const bookablePackageIds = async (
  packages: readonly Group[],
  membersByGroup: MembersByGroup,
): Promise<number[]> => {
  if (packages.length === 0) return [];
  const packageMembers = uniqueMembersFor(packages, membersByGroup);
  const [rowsByGroup, childLinks] = await Promise.all([
    getGroupPackagePricesByGroupIds(packages.map((group) => group.id)),
    hydrateListingLinks(
      listingChildren,
      packageMembers.map((member) => member.id),
    ),
  ]);
  const childrenByParent = childLinks.listingsByKey;
  const limitListings = uniqueBy((listing: ListingWithCount) => listing.id)([
    ...packageMembers,
    ...[...childrenByParent.values()].flat(),
  ]);
  const groupIdsByListingId = await listingGroups.getIdsByKeys(
    limitListings.map((listing) => listing.id),
  );
  const remaining = await getDatelessGroupRemaining(
    limitListings,
    groupIdsByListingId,
  );
  const remainingByListingId = remainingByListingOverGroups(
    limitListings.map((listing) => listing.id),
    groupIdsByListingId,
    remaining,
  );
  const toTicketListing = (listing: ListingWithCount): TicketListing =>
    buildTicketListing(
      listing,
      isRegistrationClosed(listing),
      remainingByListingId.get(listing.id),
    );
  const childrenByParentId = mappedChildrenByParentId(
    childrenByParent,
    (_parentId, child) => toTicketListing(child),
  );
  return packages
    .filter((group) => {
      const members = membersOf(group, membersByGroup);
      if (members.length === 0) return false;
      const rows = requiredMapValue(rowsByGroup, group.id);
      if (members.length < rows.length) return false;
      const ticketListings = members.map(toTicketListing);
      const maps = packageMemberMaps(rows);
      const tree = buildBookingTree({
        childrenByParentId,
        listings: ticketListings,
        packages: [
          {
            dayPrices: new Map(),
            groupId: group.id,
            hideListings: group.hidePackageListings,
            memberListingIds: members.map((member) => member.id),
            prices: maps.prices,
            quantities: maps.quantities,
          },
        ],
      });
      return (
        treePackageBundleMinimum(tree, ticketListings) <=
        packageBundleLimit(
          tree,
          packageLimitInfo(
            ticketListings,
            childrenByParentId,
            remaining,
            groupIdsByListingId,
          ),
        )
      );
    })
    .map((group) => group.id);
};

/** Which member rule keeps a group on a public surface. `bookable` needs a
 *  member the visitor can book from, so a parent projected sold out blocks the
 *  group. `served` keeps every group whose /ticket page serves. A package keeps
 *  its bookable-bundle gate. A regular group keeps one visible active non-child
 *  member even when every parent is projected sold out. */
type GroupGate = "bookable" | "served";

/** Whether the gate blocks the parents projected sold out. Bookability blocks
 *  them, because a booking needs a member to start from. A page render keeps
 *  them, sold out. */
const GATE_BLOCKS_SOLD_OUT_PARENTS: Record<GroupGate, boolean> = {
  bookable: true,
  served: false,
};

/** What a group decision reads: its member rule, and the classification a
 *  caller already computed over a superset of the ids it asks about. */
type DecisionInputs = {
  gate: GroupGate;
  shared?: Promise<DiscoveryClassification> | undefined;
};

const blockedRegularMemberIds = async (
  regularMembers: readonly ListingWithCount[],
  { gate, shared }: DecisionInputs,
): Promise<ReadonlySet<number>> => {
  if (regularMembers.length === 0) return NO_BLOCKED_MEMBERS;
  if (GATE_BLOCKS_SOLD_OUT_PARENTS[gate]) {
    const { childIds, soldOutParentIds } = await (shared ??
      classifyForDiscovery(regularMembers));
    return new Set([...childIds, ...soldOutParentIds]);
  }
  const parentIds = await listingParents.getIdsByKeys(
    regularMembers.map((member) => member.id),
  );
  return listingIdsWithLinks(parentIds);
};

/** Decide several groups from one shared member load and one classification of
 * all regular members. Package-specific trees share their database facts. The
 * gate picks the regular member rule. `shared` replaces the member
 * classification when the caller already classified a superset. */
const decideGroupIds = async (
  groupList: readonly Group[],
  membersByGroup: MembersByGroup,
  inputs: DecisionInputs,
): Promise<ReadonlySet<number>> => {
  const [packages, regular] = groupKinds(groupList);
  const regularMembers = uniqueMembersFor(regular, membersByGroup);
  const [blockedIds, packageIds] = await Promise.all([
    blockedRegularMemberIds(regularMembers, inputs),
    bookablePackageIds(packages, membersByGroup),
  ]);
  const regularIds = regular
    .filter((group) =>
      membersOf(group, membersByGroup).some(
        (member) => !blockedIds.has(member.id),
      ),
    )
    .map((group) => group.id);
  return new Set([...regularIds, ...packageIds]);
};

/** Whether one group's public booking page can accept a booking. */
export const groupBookable = async (
  group: Group,
  members: readonly ListingWithCount[],
): Promise<boolean> => {
  const ids = await decideGroupIds([group], new Map([[group.id, members]]), {
    gate: "bookable",
  });
  return ids.has(group.id);
};

/** The ids of non-hidden groups whose Book link leads to a bookable page, from
 *  one buyer-visible member read. */
export const loadBookableGroupIds = async (
  groupList: readonly Group[],
): Promise<ReadonlySet<number>> => {
  const membersByGroup = await publicMembersByGroup(groupList);
  return decideGroupIds(groupList, membersByGroup, { gate: "bookable" });
};

/** The kept groups, each with its buyer-visible members. */
const decidedGroups = (
  visibleGroups: readonly Group[],
  ids: ReadonlySet<number>,
  membersByGroup: MembersByGroup,
): GroupWithMembers[] =>
  visibleGroups
    .filter((group) => ids.has(group.id))
    .map((group) => ({
      group,
      members: membersOf(group, membersByGroup).slice(),
    }));

/** The non-hidden candidate groups, with their buyer-visible members loaded
 *  in one shared batch. */
const publicGroupMembers = async (
  candidates: readonly Group[],
): Promise<{
  membersByGroup: MembersByGroup;
  visibleGroups: readonly Group[];
}> => {
  const visibleGroups = candidates.filter((group) => !group.hidden);
  const membersByGroup = await publicMembersByGroup(visibleGroups);
  return { membersByGroup, visibleGroups };
};

/** Filter candidate groups down to non-hidden groups kept by `gate`, with
 *  their buyer-visible members loaded in one shared batch. */
export const decidePublicGroups = async (
  candidates: readonly Group[],
  gate: GroupGate,
): Promise<GroupWithMembers[]> => {
  const { membersByGroup, visibleGroups } =
    await publicGroupMembers(candidates);
  if (visibleGroups.length === 0) return [];
  const ids = await decideGroupIds(visibleGroups, membersByGroup, { gate });
  return decidedGroups(visibleGroups, ids, membersByGroup);
};

/** Load non-hidden groups one member rule keeps: one buyer-visible member
 *  read backs the decision and the returned members. */
export const loadDecidedGroups = async (
  gate: GroupGate,
): Promise<GroupWithMembers[]> =>
  decidePublicGroups(await groups.getAll(), gate);

/** One catalog surface's decided groups, with the classification its cards
 *  and feeds share. */
type DecidedGroupsAndClassification = {
  classification: Promise<DiscoveryClassification>;
  groups: GroupWithMembers[];
};

/** What a catalog surface gives the shared decision: its member rule and its
 *  own listings. */
type SurfaceInputs = {
  gate: GroupGate;
  listings: Promise<readonly ListingWithCount[]>;
};

/** The decided groups of one catalog surface, with the discovery
 *  classification its cards and feeds also read. Every buyer-visible member
 *  and the surface's own listings are classified together once. Every
 *  consumer tests only its own ids. One superset classification then
 *  answers the group gate, the listing cards, and the feeds. No surface
 *  repeats the child gate, the membership read, or the capacity read. */
export const decidePublicGroupsAndClassification = async (
  candidates: readonly Group[],
  { gate, listings }: SurfaceInputs,
): Promise<DecidedGroupsAndClassification> => {
  const { membersByGroup, visibleGroups } =
    await publicGroupMembers(candidates);
  const shared = classifyForDiscovery(
    uniqueBy((listing: ListingWithCount) => listing.id)([
      ...uniqueMembersFor(visibleGroups, membersByGroup),
      ...(await listings),
    ]),
  );
  const ids = await decideGroupIds(visibleGroups, membersByGroup, {
    gate,
    shared,
  });
  return {
    classification: shared,
    groups: decidedGroups(visibleGroups, ids, membersByGroup),
  };
};

/** Every non-hidden bookable group, with the one discovery classification the
 *  calling page's cards and feeds share. The page's own catalog load runs
 *  beside the group read, and the classification starts when both resolve. */
export const loadBookableGroupsAndClassification = async (
  listingsLoad: Promise<{ listings: readonly ListingWithCount[] }>,
): Promise<DecidedGroupsAndClassification> => {
  const [candidates, { listings }] = await Promise.all([
    groups.getAll(),
    listingsLoad,
  ]);
  return decidePublicGroupsAndClassification(candidates, {
    gate: "bookable",
    listings: Promise.resolve(listings),
  });
};

/** Packages a public surface can advertise as first-class products. */
export const loadBookablePackages = async (): Promise<GroupWithMembers[]> =>
  (await loadDecidedGroups("bookable")).filter(({ group }) => group.isPackage);

/** A package is bought as one whole bundle, so one member unavailable on the
 *  chosen date makes the whole bundle sold out for that date. */
export const soldOutPackageIds = (
  groupList: readonly GroupWithMembers[],
  unavailableIds: ReadonlySet<number>,
): ReadonlySet<number> =>
  new Set(
    groupList
      .filter(
        ({ group, members }) =>
          group.isPackage &&
          members.some(
            (member) =>
              member.listingType === "daily" && unavailableIds.has(member.id),
          ),
      )
      .map(({ group }) => group.id),
  );
