/** Group ticket pages and the package groups in a cart. */

import { hmacHash } from "#crypto/hashing.ts";
import {
  datelessGroupRemainingForGroupMembersPart,
  datelessGroupRemainingForListingsPart,
} from "#db/attendees/capacity/groups.ts";
import { directChildListingIds } from "#db/attendees/capacity/listing-groups.ts";
import { readPage } from "#db/fill-together.ts";
import type { PackagePrices } from "#db/groups/statements.ts";
import {
  groupListingIdsForGroupsQuery,
  listingGroups,
} from "#db/groups/table.ts";
import {
  getGroupBySlugIndex,
  groups,
  listingsByGroupPart,
  packageMemberPricingPart,
} from "#db/groups.ts";
import { listingEdges, readListingLinksFor } from "#db/listing-parents.ts";
import { listingsByIdsQueryPart } from "#db/listings/records.ts";
import { activeHolidaysPart } from "#features/holidays/db.ts";
import { notFoundResponse } from "#features/http/response.ts";
import { compact, requiredMapValue, unique, uniqueBy } from "#fp";
import { sortListings } from "#shared/sort-listings.ts";
import type { Group, ListingWithCount } from "#types";
import { buyerSeesMember, packageFits } from "./group-members.ts";
import { prepareBookingGroup } from "./ticket-payment.ts";
import { renderTicketFlow } from "./ticket-submit.ts";

export type CartPackage = {
  group: Group;
  listings: ListingWithCount[];
  pricing: PackagePrices;
};

/** Group pages and carts use the same calendar, active members and prices. */
const bookingGroups = async (selected: readonly Group[]) => {
  const ids = selected.map((group) => group.id);
  const packageIds = selected.flatMap((group) =>
    group.isPackage ? [group.id] : [],
  );
  const memberIdsQuery = groupListingIdsForGroupsQuery(ids);
  const childIdsQuery = directChildListingIds(memberIdsQuery);
  const { childMemberships, holidays, links, members, pricing, remaining } =
    await readPage({
      childListings: listingsByIdsQueryPart(childIdsQuery),
      childMemberships: listingGroups.idsByKeyPart(childIdsQuery),
      holidays: activeHolidaysPart(),
      links: listingEdges.bothPart(memberIdsQuery),
      members: listingsByGroupPart(ids, true),
      pricing: packageMemberPricingPart(packageIds),
      remaining: datelessGroupRemainingForGroupMembersPart(ids),
    });
  const listingsFor = (group: Group) => {
    const active = requiredMapValue(members, group.id);
    const visible = group.isPackage
      ? active
      : active.filter((member) => buyerSeesMember(group, member));
    return sortListings(visible, holidays);
  };
  const memberIds = selected.flatMap((group) =>
    listingsFor(group).map((listing) => listing.id),
  );
  listingEdges.primeBothForKeys(memberIds, links);
  const childIds = unique(
    memberIds.flatMap((id) => links.get(id)?.pointsAt ?? []),
  );
  listingGroups.primeForKeys(childIds, childMemberships);
  return { listingsFor, pricing, remaining };
};

/** Child choices and group limits need the same set of listings. */
export const primeBookingLinks = async (
  listings: readonly ListingWithCount[],
) =>
  (
    await readListingLinksFor(listings, (ids) => ({
      remaining: datelessGroupRemainingForListingsPart(ids),
    }))
  ).remaining;

/** A direct package link requires a complete bundle that still fits. A regular
 * group can show sold-out listings. */
const loadActiveGroupListings = async (group: Group) => {
  const { listingsFor, pricing, remaining } = await bookingGroups([group]);
  const listings = listingsFor(group);
  if (!listings.length) return null;
  const booking = await prepareBookingGroup(
    group,
    group.isPackage ? requiredMapValue(pricing, group.id) : null,
    listings,
    remaining,
  );
  if (
    booking.pricing &&
    !packageFits(group, listings, booking.pricing, booking.capacity)
  ) {
    return null;
  }
  return { ...booking, listings };
};

const loadActiveGroupListingsBySlug = async (slug: string) => {
  const group = await getGroupBySlugIndex(await hmacHash(slug));
  return group ? loadActiveGroupListings(group) : null;
};

/** The package API applies the same checks as the direct ticket page. */
export const loadBookablePackageBySlug = async (slug: string) => {
  const loaded = await loadActiveGroupListingsBySlug(slug);
  return loaded?.capacity
    ? { ...loaded, listings: loaded.capacity.ticketsFor(loaded.listings) }
    : null;
};

/** A cart keeps sold-out bundles so the buyer can still book other items.
 * The price rows count inactive members too. Never sell a partial bundle. */
export const loadCartPackagesBySlugs = async (
  slugs: readonly string[],
): Promise<(CartPackage | null)[]> => {
  if (!slugs.length) return [];
  const bySlug = await groups.getByKeys(await Promise.all(slugs.map(hmacHash)));
  const packages = uniqueBy((group: Group) => group.id)(
    compact(bySlug).filter((group) => group.isPackage),
  );
  if (!packages.length) return slugs.map(() => null);
  const { listingsFor, pricing } = await bookingGroups(packages);
  const completeById = new Map(
    packages.map((group) => {
      const prices = requiredMapValue(pricing, group.id);
      const listings = listingsFor(group);
      const complete =
        listings.length > 0 && listings.length === prices.rows.length;
      return [
        group.id,
        complete ? { group, listings, pricing: prices } : null,
      ] as const;
    }),
  );
  return bySlug.map((group) =>
    group === null ? null : (completeById.get(group.id) ?? null),
  );
};

export const handleGroupTicket = async (
  request: Request,
  group: Group,
  mode?: "calculate",
): Promise<Response> => {
  const loaded = await loadActiveGroupListings(group);
  if (!loaded) return notFoundResponse();
  return renderTicketFlow(request, [group.slug], {
    bookingGroup: loaded,
    ...(mode !== undefined ? { mode } : {}),
  })(loaded.listings);
};
