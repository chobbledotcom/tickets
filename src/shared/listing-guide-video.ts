// effects: pure
/**
 * Which recorded guide explains a listing template's create form. The physical
 * product form differs from the general one, so it has its own video. Every
 * other template, and Custom, uses the general guide.
 */

import { type GuideVideoAssets, guideVideoFor } from "./guide-video.ts";
import type { TemplateId } from "./listing-templates.ts";

const CREATE_LISTING_GUIDE_SLUG = "create-a-listing";

/** The guide slug for each named listing template. Custom listings use the
 * general guide. */
export const LISTING_GUIDE_SLUGS = {
  "day-pass": "create-a-day-pass",
  donation: "create-a-donation",
  "hireable-item": "create-a-hireable-item",
  "one-off-event": "create-an-event",
  "online-digital": "create-a-digital-product",
  "physical-product": "create-a-physical-product",
  subscription: "create-a-subscription",
  "weekly-event": "create-a-weekly-class",
} satisfies Record<TemplateId, string>;

/** The guide slug for a template's create form. */
const listingGuideSlug = (templateId: string | null | undefined): string =>
  templateId !== null &&
  templateId !== undefined &&
  Object.hasOwn(LISTING_GUIDE_SLUGS, templateId)
    ? LISTING_GUIDE_SLUGS[templateId as TemplateId]
    : CREATE_LISTING_GUIDE_SLUG;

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
