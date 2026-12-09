// effects: pure
/**
 * Which recorded guide explains a listing template's create form. The physical
 * product form differs from the general one, so it has its own video. Every
 * other template, and Custom, uses the general guide.
 */

import { type GuideVideoAssets, guideVideoFor } from "./guide-video.ts";

const CREATE_LISTING_GUIDE_SLUG = "create-a-listing";
export const CREATE_PHYSICAL_PRODUCT_GUIDE_SLUG = "create-a-physical-product";

/** The guide slug for a template's create form. */
const listingGuideSlug = (templateId: string | null | undefined): string =>
  templateId === "physical-product"
    ? CREATE_PHYSICAL_PRODUCT_GUIDE_SLUG
    : CREATE_LISTING_GUIDE_SLUG;

export interface ListingGuideVideo {
  slug: string;
  video: string;
}

/** The video for a template's create form. A template with no published video
 * falls back to the general guide. The page then keeps a video until the new
 * recording is published. */
export const listingGuideVideo = (
  videos: GuideVideoAssets,
  templateId: string | null | undefined,
): ListingGuideVideo | null => {
  const slug = listingGuideSlug(templateId);
  const specific = guideVideoFor(videos, slug);
  if (specific !== null) return { slug, video: specific.video };
  const general = guideVideoFor(videos, CREATE_LISTING_GUIDE_SLUG);
  return general === null
    ? null
    : { slug: CREATE_LISTING_GUIDE_SLUG, video: general.video };
};
