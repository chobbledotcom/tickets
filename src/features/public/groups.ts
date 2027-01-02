/** Group ticket pages and the package groups in a cart. */

import { hmacHash } from "#crypto/hashing.ts";
import { projectPart, readPage, readWhenPresent } from "#db/fill-together.ts";
import type {
  PackageMemberPricing,
  PackagePrices,
} from "#db/groups/statements.ts";
import { activeGroupListingIdsQuery } from "#db/groups/table.ts";
import {
  activeGroupMembersPart,
  groups,
  indexGroupMembers,
  indexPackagePricing,
  listingsByGroupPart,
  packageMemberPricingPart,
  packagePricingRowsPart,
} from "#db/groups.ts";
import {
  type BookingLinkRows,
  bookingLinkParts,
  primeBookingLinkRows,
} from "#db/listing-parents.ts";
import { equal } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { activeHolidaysPart, type Holiday } from "#features/holidays/db.ts";
import { notFoundResponse } from "#features/http/response.ts";
import { compact, requiredMapValue, uniqueBy } from "#fp";
import { sortListings } from "#shared/sort-listings.ts";
import type { Group, ListingWithCount } from "#types";
import { loadPackageCapacity } from "./child-listings.ts";
import { buyerSeesMember, packageFits } from "./group-members.ts";
import { distinctListings } from "./ticket-listings.ts";
import { prepareBookingGroup } from "./ticket-payment.ts";
import { renderTicketFlow } from "./ticket-submit.ts";

export type CartPackage = {
  group: Group;
  listings: ListingWithCount[];
  pricing: PackagePrices;
};

const finishBookingGroups = (
  selected: readonly Group[],
  members: ReadonlyMap<number, ListingWithCount[]>,
  holidays: Holiday[],
  pricing: Map<number, PackageMemberPricing>,
  links: BookingLinkRows,
) => {
  primeBookingLinkRows(
    distinctListings(
      selected.flatMap((group) => requiredMapValue(members, group.id)),
    ),
    links,
  );
  const listingsFor = (group: Group) => {
    const active = requiredMapValue(members, group.id);
    const visible = group.isPackage
      ? active
      : active.filter((member) => buyerSeesMember(group, member));
    return sortListings(visible, holidays);
  };
  return { listingsFor, pricing };
};

/** Group pages and carts use the same calendar, active members and prices. */
const bookingGroups = async (selected: readonly Group[]) => {
  const ids = selected.map((group) => group.id);
  const packageIds = selected.flatMap((group) =>
    group.isPackage ? [group.id] : [],
  );
  const { holidays, members, pricing, ...links } = await readPage({
    ...bookingLinkParts(activeGroupListingIdsQuery(ids)),
    holidays: activeHolidaysPart(),
    members: listingsByGroupPart(ids, true),
    pricing: packageMemberPricingPart(packageIds),
  });
  return finishBookingGroups(selected, members, holidays, pricing, links);
};

const prepareFittingPackage = async (
  group: Group,
  pricing: PackagePrices,
  listings: ListingWithCount[],
) => {
  if (!listings.length) return null;
  const capacity = await loadPackageCapacity(listings);
  return packageFits(group, listings, pricing, capacity)
    ? { capacity, group, listings, pricing }
    : null;
};

/** A direct package link requires a complete bundle that still fits. A regular
 * group can show sold-out listings. */
const loadActiveGroupListings = async (group: Group) => {
  const { listingsFor, pricing } = await bookingGroups([group]);
  const listings = listingsFor(group);
  if (group.isPackage) {
    return prepareFittingPackage(
      group,
      requiredMapValue(pricing, group.id),
      listings,
    );
  }
  if (!listings.length) return null;
  return { ...(await prepareBookingGroup(group, null, listings)), listings };
};

/** The package API applies the same checks as the direct ticket page. */
export const loadBookablePackageBySlug = async (slug: string) => {
  const slugIndex = await hmacHash(slug);
  const packageIds = from(tables.groups)
    .as("slugPackage")
    .where((group) => [
      equal(group.slugIndex, slugIndex),
      equal(group.isPackage, 1),
    ])
    .values((group) => group.id);
  const loaded = await readWhenPresent(
    projectPart(groups.byKeysPart([slugIndex]), ([group]) => group ?? null),
    {
      ...bookingLinkParts(activeGroupListingIdsQuery(packageIds)),
      holidays: activeHolidaysPart(),
      members: activeGroupMembersPart(packageIds),
      pricing: packagePricingRowsPart(packageIds),
    },
    (group) => group.isPackage,
  );
  if (loaded === null) return null;
  const { primary: group, holidays, members, pricing, ...links } = loaded;
  const { listingsFor, pricing: pricingByGroup } = finishBookingGroups(
    [group],
    indexGroupMembers([group.id], members),
    holidays,
    indexPackagePricing([group.id], pricing),
    links,
  );
  const ready = await prepareFittingPackage(
    group,
    requiredMapValue(pricingByGroup, group.id),
    listingsFor(group),
  );
  return ready
    ? { ...ready, listings: ready.capacity.ticketsFor(ready.listings) }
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
