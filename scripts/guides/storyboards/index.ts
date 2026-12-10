/** Every tutorial this repository can record. Adding a guide is a new file
 * here and a baseline beside it; the recorder and the check need no change. */

import type { GuideStoryboard } from "#scripts/guides/storyboard.ts";
import { addCustomerGuide } from "./add-a-customer.ts";
import { createListingGuide } from "./create-listing.ts";
import { createPhysicalProductGuide } from "./create-physical-product.ts";
import { LISTING_TYPE_GUIDES } from "./listing-types.ts";

export const GUIDE_STORYBOARDS = [
  createListingGuide,
  createPhysicalProductGuide,
  addCustomerGuide,
  ...LISTING_TYPE_GUIDES,
] as const;

export const guideStoryboard = (slug: string): GuideStoryboard => {
  const found = GUIDE_STORYBOARDS.find((guide) => guide.slug === slug);
  if (!found) {
    throw new Error(
      `Unknown guide ${slug}. Choose ${GUIDE_STORYBOARDS.map(({ slug }) => slug).join(", ")}.`,
    );
  }
  return found;
};

export const GUIDE_SLUGS = GUIDE_STORYBOARDS.map(({ slug }) => slug);
