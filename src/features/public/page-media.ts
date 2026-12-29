import { pageImageUrls } from "#db/image-urls.ts";
import { itemGallery } from "#db/images.ts";
import { settingsRead } from "#db/settings/read.ts";
import { itemReviews } from "#features/reviews/db.ts";
import {
  itemLinkTargets,
  type ReviewItemLinkType,
} from "#shared/item-links/target.ts";
import { getIframeMode } from "#shared/request-context.ts";
import { publicMenu } from "./site-nav.ts";

export const pageLayout = (content: string | null, nav = publicMenu(null)) => ({
  images: pageImageUrls([content, settingsRead.siteFooter]),
  nav,
});

/** A combo has no single gallery. Embedded pages never show reviews. */
export const pageMedia = (
  target: { type: ReviewItemLinkType; id: number } | null,
) => {
  const item = target && itemLinkTargets.of(target.type)(target.id);
  return {
    galleryImages: itemGallery(item),
    reviews: itemReviews(
      item && settingsRead.reviewsEnabled && !getIframeMode() ? item : null,
    ),
  };
};
