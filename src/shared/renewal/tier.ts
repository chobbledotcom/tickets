/** Which listings can sell renewal months. A tier listing qualifies when it
 *  is purchase-only, hidden, active, priced by the month, and not itself a
 *  site plan. A dual-role listing assigns a new site and extends a renewal. */

import { projectPart, readPart } from "#db/fill-together.ts";
import { allListingsPart, type getAllListings } from "#db/listings/records.ts";
import { sort } from "#fp";

export type TierListing = Awaited<ReturnType<typeof getAllListings>>[number];
export type RenewalTierListing = Pick<
  TierListing,
  "active" | "assignBuiltSite" | "hidden" | "monthsPerUnit" | "purchaseOnly"
>;

export const isQualifyingTierListing = (listing: RenewalTierListing): boolean =>
  listing.purchaseOnly &&
  listing.hidden &&
  listing.monthsPerUnit > 0 &&
  listing.active &&
  !listing.assignBuiltSite;

/** All listings that qualify as renewal tiers, as a page part. */
export const qualifyingTierListingsPart = () =>
  projectPart(allListingsPart(), (listings) =>
    listings.filter(isQualifyingTierListing),
  );

/** All listings that qualify as renewal tiers. */
export const getQualifyingTierListings = (): Promise<TierListing[]> =>
  readPart(qualifyingTierListingsPart());

/** Pick the cheapest qualifying tier listing. */
export const pickTierListing = async (): Promise<TierListing | null> => {
  const qualifying = await getQualifyingTierListings();
  const [cheapest] = sort(
    (a: (typeof qualifying)[number], b: (typeof qualifying)[number]) =>
      a.unitPrice - b.unitPrice,
  )(qualifying);
  return cheapest ?? null;
};
