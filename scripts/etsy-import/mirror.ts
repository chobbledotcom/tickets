/** Image mirroring for one imported Etsy listing.
 *
 *  Names are deterministic, so a retry finds the same image. An image already
 *  linked to the listing is left alone. An image linked to another record is a
 *  fault, because taking it would remove that record's image.
 */

import { fetchEtsyImage, imageName } from "#scripts/etsy-import/images.ts";
import { cleanListingName } from "#scripts/etsy-import/match.ts";
import {
  emptyImageReport,
  type RowImageReport,
} from "#scripts/etsy-import/report.ts";
import type { SiteGateway, SiteImage } from "#scripts/etsy-import/site.ts";
import type { EtsySnapshotRow } from "#scripts/etsy-import/snapshot.ts";
import { errorMessage } from "#shared/error-message.ts";

export type ImageReport = {
  readonly errors: string[];
  readonly report: RowImageReport;
};

type ImageOutcome = "created" | "failed" | "linked" | "skipped";

type ImageResult = {
  readonly error: string | null;
  readonly image: SiteImage | null;
  readonly outcome: ImageOutcome;
};

type ImageContext = {
  readonly gateway: SiteGateway;
  readonly listingId: number;
  readonly request: typeof fetch;
  readonly row: EtsySnapshotRow;
};

const failed = (message: string): ImageResult => ({
  error: message,
  image: null,
  outcome: "failed",
});

const done = (image: SiteImage, outcome: ImageOutcome): ImageResult => ({
  ...{ image, outcome },
  error: null,
});

/** Run one image write and answer its stored image, or its fault. */
const withImage = async (
  write: () => Promise<SiteImage>,
  outcome: ImageOutcome,
): Promise<ImageResult> => {
  try {
    return done(await write(), outcome);
  } catch (error) {
    return failed(errorMessage(error));
  }
};

const hasListing = (image: SiteImage, listingId: number): boolean =>
  image.items.some(
    (item) => item.item_type === "listing" && item.item_id === listingId,
  );

const listingItem = (listingId: number) =>
  ({ item_id: listingId, item_type: "listing" }) as const;

const mirrorExisting = (
  context: ImageContext,
  image: SiteImage,
): Promise<ImageResult> | ImageResult => {
  if (hasListing(image, context.listingId)) return done(image, "skipped");
  return withImage(async () => {
    const items = [...image.items, listingItem(context.listingId)];
    await context.gateway.updateImageItems(image.id, items);
    return { ...image, items };
  }, "linked");
};

const mirrorNew = (
  context: ImageContext,
  name: string,
  url: string,
  imageIndex: number,
): Promise<ImageResult> =>
  withImage(async () => {
    const fetched = await fetchEtsyImage(url, context.request);
    const imageId = await context.gateway.createImage({
      alt_text: `${cleanListingName(context.row.title)} photograph ${imageIndex}`,
      content_type: fetched.contentType,
      file: fetched.base64,
      name,
    });
    const items = [listingItem(context.listingId)];
    await context.gateway.updateImageItems(imageId, items);
    return { id: imageId, items, name };
  }, "created");

type MutableImageReport = {
  -readonly [Key in keyof RowImageReport]: RowImageReport[Key];
};

const recordImageResult = (
  report: MutableImageReport,
  errors: string[],
  name: string,
  position: number,
  result: ImageResult,
  images: SiteImage[],
): void => {
  report[result.outcome] += 1; // single-assignment-ignore: The report counts each image outcome once.
  if (result.error !== null) {
    errors.push(`Image ${name}: ${result.error}`); // single-assignment-ignore: The error list grows in image order.
  }
  if (result.image !== null) {
    if (position < 0) {
      images.push(result.image); // single-assignment-ignore: The image list takes each new image once.
    } else {
      images[position] = result.image; // single-assignment-ignore: The image list replaces a stored image once.
    }
  }
};

/** Download, create and link each image of one listing. A fault on one image
 *  does not stop the others. */
export const mirrorImages = async (
  context: ImageContext,
  images: SiteImage[],
  limit: number,
): Promise<ImageReport> => {
  const report = { ...emptyImageReport() };
  const errors: string[] = [];
  const slice = context.row.images.slice(0, limit);
  for (const [index, url] of slice.entries()) {
    const name = imageName(context.row.id, index + 1);
    const position = images.findIndex((image) => image.name === name);
    const existing = position < 0 ? null : images[position];
    const result =
      existing === undefined || existing === null
        ? await mirrorNew(context, name, url, index + 1)
        : await mirrorExisting(context, existing);
    recordImageResult(report, errors, name, position, result, images);
  }
  return { errors, report };
};
