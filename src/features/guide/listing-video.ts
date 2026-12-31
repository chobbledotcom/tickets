// effects: pure
/**
 * Which recorded guide explains a listing template's create form. The physical
 * product form differs from the general one, so it has its own video. Every
 * other template, and Custom, uses the general guide.
 */

import { listingTemplateOrNull } from "#shared/listings/templates.ts";
import { type GuideVideoAssets, guideVideoFor } from "./video.ts";

const CREATE_LISTING_GUIDE_SLUG = "create-a-listing";

/** The guide slug for a template's create form. Custom and unknown templates
 *  use the general guide. */
const listingGuideSlug = (templateId: string | null | undefined): string =>
  listingTemplateOrNull(templateId)?.guideSlug ?? CREATE_LISTING_GUIDE_SLUG;

/** The video for a template's create form. A template with no published video
 * falls back to the general guide. The page then keeps a video until the new
 * recording is published. */
export const listingGuideVideoUrl = (
  videos: GuideVideoAssets,
  templateId: string | null | undefined,
): string | null =>
  guideVideoFor(videos, listingGuideSlug(templateId))?.video ??
  guideVideoFor(videos, CREATE_LISTING_GUIDE_SLUG)?.video ??
  null;
