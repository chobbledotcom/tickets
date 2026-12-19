import { attributesByTarget, selectedOptionRows } from "#db/attributes.ts";
import { pageRows } from "#db/fill-together.ts";
import { addPageImageUrls, pageImageReads } from "#db/image-urls.ts";
import { fullImagesOfItem } from "#db/images.ts";
import { publicPageCache } from "#db/public-page-reads.ts";
import { reviewsForItem } from "#db/reviews.ts";
import { settingsRead } from "#db/settings/read.ts";
import type { ReviewItemLinkType } from "#shared/item-links/target.ts";
import { getIframeMode, getPageImageUrls } from "#shared/request-context.ts";
import { publicMenu } from "./site-nav.ts";

/** Only a fresh public render can bypass the versioned picture cache. */
export const pageLayout = (content: string | null, nav = publicMenu(null)) => {
  const texts = [content, settingsRead.siteFooter];
  const fresh = publicPageCache() !== undefined;
  return {
    images: {
      alongside: fresh ? undefined : addPageImageUrls(texts),
      reads: fresh ? pageImageReads(texts) : [],
      rows: getPageImageUrls,
    },
    nav,
  };
};

export const listingAttributes = (ids: number[]) => {
  const options = pageRows(
    ids.length ? selectedOptionRows("listing", ids) : null,
  );
  return {
    reads: options.reads,
    rows: () => attributesByTarget(options.rows()),
  };
};

/** A combo has no single gallery. Embedded pages never show reviews. */
export const pageMedia = (
  target: { type: ReviewItemLinkType; id: number } | null,
) => ({
  galleryImages: pageRows(target && fullImagesOfItem(target.type, target.id)),
  reviews: pageRows(
    target && settingsRead.reviewsEnabled && !getIframeMode()
      ? reviewsForItem(target.type, target.id)
      : null,
  ),
});
