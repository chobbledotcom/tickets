// effects: pure
/** The read-only preview of a checked example-data blueprint. */

import type { SeedBlueprint } from "#shared/seeds/blueprint.ts";
import { customerTotal } from "#shared/seeds/quantities.ts";

export type PreviewListing = {
  customers: number;
  maxAttendees: number;
  name: string;
};

export type SeedPreview = {
  listings: PreviewListing[];
  totals: {
    customers: number;
    listings: number;
  };
};

/** The listing rows and their totals. */
export const previewOf = (blueprint: SeedBlueprint): SeedPreview => ({
  listings: blueprint.listings.map((listing) => ({
    customers: listing.customers,
    maxAttendees: listing.maxAttendees,
    name: listing.name,
  })),
  totals: {
    customers: customerTotal(blueprint.listings),
    listings: blueprint.listings.length,
  },
});
