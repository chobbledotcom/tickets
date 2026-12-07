// effects: pure
/** The read-only preview of a checked example-data blueprint. */

import type { SeedBlueprint } from "#shared/seeds/blueprint.ts";
import { customerTotal } from "#shared/seeds/quantities.ts";
import { rowsAt } from "#shared/seeds/rows.ts";
import type { ListingType } from "#types";

export type PreviewListing = {
  customers: number;
  groups: string[];
  maxAttendees: number;
  name: string;
  type: ListingType;
};

export type PreviewGroup = {
  isPackage: boolean;
  members: string[];
  name: string;
};

export type SeedPreview = {
  groups: PreviewGroup[];
  listings: PreviewListing[];
  totals: {
    customers: number;
    groups: number;
    listings: number;
  };
};

/** Each edge appears from both sides: a group names its members, and a listing
 *  names its groups. */
export const previewOf = (blueprint: SeedBlueprint): SeedPreview => ({
  groups: blueprint.groups.map((group) => ({
    isPackage: group.isPackage,
    members: rowsAt(group.members, blueprint.listings).map(
      (listing) => listing.name,
    ),
    name: group.name,
  })),
  listings: blueprint.listings.map((listing, index) => ({
    customers: listing.customers,
    groups: blueprint.groups.flatMap((group) =>
      group.members.includes(index) ? [group.name] : [],
    ),
    maxAttendees: listing.maxAttendees,
    name: listing.name,
    type: listing.listingType,
  })),
  totals: {
    customers: customerTotal(blueprint.listings),
    groups: blueprint.groups.length,
    listings: blueprint.listings.length,
  },
});
