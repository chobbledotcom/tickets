import { type FillableRead, pageRows } from "#db/fill-together.ts";
import { fullImagesOfItem } from "#db/images.ts";
import { reviewsForItem } from "#db/reviews.ts";
import { settingsRead } from "#db/settings/read.ts";
import type { ReviewItemLinkType } from "#shared/item-links/target.ts";
import { getIframeMode } from "#shared/request-context.ts";

/** A combo has no single gallery. Embedded pages never show reviews. */
export const loadPageMedia = async <Nav>(
  target: { type: ReviewItemLinkType; id: number } | null,
  load: (reads: FillableRead[]) => Promise<Nav>,
) => {
  const images = pageRows(target && fullImagesOfItem(target.type, target.id));
  const reviews = pageRows(
    target && settingsRead.reviewsEnabled && !getIframeMode()
      ? reviewsForItem(target.type, target.id)
      : null,
  );
  const nav = await load([...images.reads, ...reviews.reads]);
  return { galleryImages: images.rows(), nav, reviews: reviews.rows() };
};
