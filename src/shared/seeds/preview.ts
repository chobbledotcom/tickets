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

/** One row that a review is about. */
export type PreviewItem = { kind: "groups" | "listings"; name: string };

export type PreviewReview = {
  about: PreviewItem[];
  name: string;
  rating: number | null;
};

export type SeedPreview = {
  groups: PreviewGroup[];
  listings: PreviewListing[];
  reviews: PreviewReview[];
  totals: {
    customers: number;
    groups: number;
    listings: number;
    reviews: number;
  };
};

/** The rows of one kind that a review is about. */
const aboutOf = (
  kind: PreviewItem["kind"],
  links: readonly number[],
  rows: readonly { name: string }[],
): PreviewItem[] => rowsAt(links, rows).map(({ name }) => ({ kind, name }));

/** Each edge appears from both sides: a group names its members, and a listing
 *  names its groups. A review names the rows that it is about. */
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
  reviews: blueprint.reviews.map((review) => ({
    about: [
      ...aboutOf("listings", review.listings, blueprint.listings),
      ...aboutOf("groups", review.groups, blueprint.groups),
    ],
    name: review.name,
    rating: review.rating,
  })),
  totals: {
    customers: customerTotal(blueprint.listings),
    groups: blueprint.groups.length,
    listings: blueprint.listings.length,
    reviews: blueprint.reviews.length,
  },
});
