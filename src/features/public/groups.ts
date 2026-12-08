/**
 * Group ticket context and routing
 */

import { hmacHash } from "#crypto/hashing.ts";
import { groupListings } from "#db/groups/table.ts";
import {
  getGroupBySlugIndex,
  groups,
  readGroupMembersWith,
} from "#db/groups.ts";
import { getActiveHolidays, type Holiday } from "#db/holidays.ts";
import { compact, requiredMapValue, uniqueBy } from "#fp";
import { notFoundResponse } from "#routes/response.ts";
import type { ResponseHandler } from "#shared/response-steps.ts";
import { sortListings } from "#shared/sort-listings.ts";
import type { Group, ListingWithCount } from "#types";
import { getVisibleGroupMembers, groupBookable } from "./group-liveness.ts";
import { renderTicketFlow } from "./ticket-submit.ts";

/** A group resolved with its buyer-visible active listings. */
export type GroupWithListings = {
  group: Group;
  listings: ListingWithCount[];
};

/** Build a by-slug group loader: resolve the slug to its group (null for an
 * unknown slug), then hand the group to the given loader. The one place every
 * public group page turns a slug into a group. */
const groupListingsLoader =
  (load: (group: Group) => Promise<GroupWithListings | null>) =>
  async (slug: string): Promise<GroupWithListings | null> => {
    const group = await getGroupBySlugIndex(await hmacHash(slug));
    return group === null ? null : load(group);
  };

/** Load a group by slug with its buyer-visible active listings, or null when
 * the slug is unknown or the group has none. A package is all-or-nothing. A
 * saved /ticket/<package> URL must not sell an incomplete or sold-out bundle
 * even though /listings and the group QR already hide it. Apply the SAME gate
 * they use. A regular group still renders its sold-out members. */
const loadActiveGroupListingsBySlug = groupListingsLoader(async (group) => {
  const [visible, holidays] = await Promise.all([
    getVisibleGroupMembers(group),
    getActiveHolidays(),
  ]);
  const sorted = sortListings(visible, holidays);
  if (sorted.length === 0) return null;
  if (group.isPackage && !(await groupBookable(group, visible))) {
    return null;
  }
  return { group, listings: sorted };
});

/** Load group by slug and its buyer-visible active listings, return 404 if
 * empty ({@link loadActiveGroupListingsBySlug}). */
const withActiveGroupListingsBySlug = async (
  slug: string,
  handler: ResponseHandler<[group: Group, listings: ListingWithCount[]]>,
): Promise<Response> => {
  const loaded = await loadActiveGroupListingsBySlug(slug);
  return loaded ? handler(loaded.group, loaded.listings) : notFoundResponse();
};

/** Load a live, BOOKABLE package group by slug with its visible active members.
 * Returns null for an unknown slug, a non-package, or a bundle that no longer
 * fits. This is the JSON API twin of the /ticket/<group-slug> gate. */
export const loadBookablePackageBySlug = async (
  slug: string,
): Promise<GroupWithListings | null> => {
  const loaded = await loadActiveGroupListingsBySlug(slug);
  return loaded?.group.isPackage ? loaded : null;
};

/** Load the COMPLETE package group for each cart slug, in slug order. A slug
 * returns null when it is unknown, not a package, empty, or missing a
 * deactivated member. An incomplete bundle must never sell partially. Unlike
 * `/ticket/<group>`, the bundle does not need to fit. A cart renders a
 * sold-out package dimmed so the rest still books, like order-gallery cards.
 *
 * Groups, members, membership, and holidays are read together. A long cart URL
 * costs a fixed handful of reads instead of four per slug. This stays within
 * the request subrequest limit. */
export const loadCartPackagesBySlugs = async (
  slugs: readonly string[],
): Promise<(GroupWithListings | null)[]> => {
  const noPackages = slugs.map(() => null);
  if (slugs.length === 0) return noPackages;
  const slugIndices = await Promise.all(slugs.map(hmacHash));
  const bySlug = await groups.getByKeys(slugIndices);
  const packages = uniqueBy((group: Group) => group.id)(
    compact(bySlug).filter((group) => group.isPackage),
  );
  if (packages.length === 0) return noPackages;
  const { members: membersByGroup, more } = await readGroupMembersWith(
    packages,
    (groupIds) =>
      Promise.all([groupListings.getIdsByKeys(groupIds), getActiveHolidays()]),
    true,
  );
  const [memberIdsByGroup, holidays] = more;
  const completeById = new Map(
    packages.map((group) => [
      group.id,
      completePackageListings(
        group,
        requiredMapValue(membersByGroup, group.id),
        requiredMapValue(memberIdsByGroup, group.id),
        holidays,
      ),
    ]),
  );
  return bySlug.map((group) =>
    group === null ? null : (completeById.get(group.id) ?? null),
  );
};

/** The package's members, sorted for display, when the bundle is complete —
 * every member row still resolves to an active listing. Null otherwise. */
const completePackageListings = (
  group: Group,
  members: readonly ListingWithCount[],
  allMemberIds: readonly number[],
  holidays: Holiday[],
): GroupWithListings | null =>
  members.length === 0 || members.length < allMemberIds.length
    ? null
    : { group, listings: sortListings([...members], holidays) };

/** Handle group ticket page by slug. With `mode: "calculate"` a POST prices the
 * group booking as a quote instead of completing it. */
export const handleGroupTicketBySlug = (
  request: Request,
  slug: string,
  mode?: "calculate",
): Promise<Response> =>
  withActiveGroupListingsBySlug(slug, (group, listings) =>
    renderTicketFlow(request, [slug], {
      group,
      ...(mode !== undefined ? { mode } : {}),
    })(listings),
  );
