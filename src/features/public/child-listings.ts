/** The child listings a parent set loads and projects: the parent→children
 * map the booking pages, the fold, and the order gallery share. */

import type { TicketListing } from "#booking/model.ts";
import type { GroupCapacityInfo } from "#booking/package-cap.ts";
import {
  getDatelessGroupRemaining,
  remainingByListingOverGroups,
} from "#db/attendees/capacity/groups.ts";
import { listingGroups } from "#db/groups/table.ts";
import { hydrateListingLinks, listingChildren } from "#db/listing-parents.ts";
import { mapById, requiredMapValue, unique } from "#fp";
import { mapMapValues } from "#shared/fp/records.ts";
import type { ListingWithCount } from "#types";
import {
  buildTicketListingsWithGroupCapacity,
  distinctListings,
  listingBatch,
  ticketListingWithCapacity,
} from "./ticket-listings.ts";
import type { ChildrenByParentId } from "./types.ts";

const childRows = async (ids: number[]) =>
  (await hydrateListingLinks(listingChildren, ids)).listingsByKey;

const ticketsFrom =
  (byId: ReadonlyMap<number, TicketListing>) =>
  (listings: readonly ListingWithCount[]) =>
    listings.map((listing) => requiredMapValue(byId, listing.id));

export type PackageCapacity = GroupCapacityInfo & {
  childrenByParentId: ChildrenByParentId;
  ticketsFor: (members: readonly ListingWithCount[]) => TicketListing[];
};

/** One set of limits for the whole bundle, including shared child choices.
 * A new request reads the current stock. Checkout checks the chosen dates. */
export const loadPackageCapacity = async (
  members: readonly ListingWithCount[],
  preloadedGroupRemaining?: ReadonlyMap<number, number>,
): Promise<PackageCapacity> => {
  const children = await childRows(members.map((member) => member.id));
  const { all, ids } = listingBatch([
    ...members,
    ...[...children.values()].flat(),
  ]);
  const groupIdsByListingId = await listingGroups.getIdsByKeys(ids);
  const groupRemainingByGroupId =
    preloadedGroupRemaining ??
    (await getDatelessGroupRemaining(all, groupIdsByListingId));
  const remaining = remainingByListingOverGroups(
    ids,
    groupIdsByListingId,
    groupRemainingByGroupId,
  );
  return ticketCapacity(all, children, remaining, {
    groupIdsByListingId,
    groupRemainingByGroupId,
  });
};

/** Cards and packages share these rows but keep their own display order. */
export const ticketCapacity = (
  all: readonly ListingWithCount[],
  children: ReadonlyMap<number, ListingWithCount[]>,
  remaining: ReadonlyMap<number, number>,
  groups: GroupCapacityInfo,
): PackageCapacity => {
  const ticketsFor = ticketsFrom(
    mapById(ticketListingWithCapacity(remaining))(all),
  );
  return {
    ...groups,
    childrenByParentId: mapMapValues(children, ticketsFor),
    ticketsFor,
  };
};

/**
 * Children are loaded by relationship only. Bookability is evaluated at render
 * and submit against the resolved date.
 *
 * Keeping the date-less group cap off a daily parent's children needs no code
 * here. That aggregate already excludes every daily listing, and a daily
 * parent's group is type-homogeneous, so any child co-grouped with it is daily
 * too. Per-date capacity is left to the date-aware checkAvailability, which
 * rejects and never clamps.
 */
export const loadChildrenByParentId = async (
  listings: TicketListing[],
  groupRemainingByGroupId?: ReadonlyMap<number, number>,
): Promise<ChildrenByParentId> => {
  const children = await childRows(listings.map((e) => e.listing.id));
  const hydrated = await buildTicketListingsWithGroupCapacity(
    distinctListings([...children.values()].flat()),
    groupRemainingByGroupId,
  );
  const byId = new Map(hydrated.map((info) => [info.listing.id, info]));
  return mapMapValues(children, ticketsFrom(byId));
};

/** Every parent's children flattened to their listings, in parent order. */
export const allChildListings = (
  childrenByParentId: ChildrenByParentId,
): ListingWithCount[] =>
  [...childrenByParentId.values()].flat().map((child) => child.listing);

/** A child can also have its own place in the cart. */
export const listingIdsWithChildren = (
  listingIds: number[],
  children: ChildrenByParentId,
): number[] =>
  children.size
    ? unique([
        ...listingIds,
        ...allChildListings(children).map((listing) => listing.id),
      ])
    : listingIds;
