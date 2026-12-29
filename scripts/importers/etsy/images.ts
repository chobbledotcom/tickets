/** Image download and mirroring for the Etsy importer.
 *
 *  The snapshot is local input and may have been edited. Only HTTPS addresses
 *  on Etsy's image hosts are fetched. A failed or non-image answer is a row
 *  fault, never a stored image. Names are deterministic, so a retry finds the
 *  same image. An image already linked to the listing is left alone.
 */

import type * as v from "valibot";
import type { CreateImageBodySchema } from "#features/images/api-schema.ts";
import { mapSequential } from "#fp";
import { attempt } from "#scripts/importers/command.ts";
import { cleanListingName } from "#scripts/importers/etsy/match.ts";
import type { RowImageReport } from "#scripts/importers/etsy/report.ts";
import type { SiteImage } from "#scripts/importers/etsy/site.ts";
import type { EtsySnapshotRow } from "#scripts/importers/etsy/snapshot.ts";
import {
  type AdminApiTransport,
  adminApiWrite,
} from "#shared/admin-api-client.ts";
import type { ItemRefSchema } from "#shared/admin-api-item-links.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { isSafeServerFetchUrl } from "#shared/url-safety.ts";

type ItemRef = v.InferOutput<typeof ItemRefSchema>;
export type ImageUpload = v.InferOutput<typeof CreateImageBodySchema>;

/** The deterministic image name for one Etsy listing and image position. */
export const imageName = (etsyId: string, position: number): string =>
  `etsy-${etsyId}-${position.toString()}`;

const onEtsyHost = (host: string): boolean =>
  host === "etsy.com" ||
  host.endsWith(".etsy.com") ||
  host === "etsystatic.com" ||
  host.endsWith(".etsystatic.com");

/** Whether a snapshot image URL is one Etsy serves. */
export const isEtsyImageUrl = (value: string): boolean =>
  isSafeServerFetchUrl(value) && onEtsyHost(new URL(value).hostname);

export type FetchedImage = {
  readonly base64: string;
  readonly contentType: string;
};

/** Fetch one Etsy image as the bytes the image API takes. */
export const fetchEtsyImage = async (
  url: string,
  request: typeof fetch,
): Promise<FetchedImage> => {
  if (!isEtsyImageUrl(url)) {
    throw new Error("The image address is not an HTTPS Etsy image.");
  }
  const response = await request(url);
  if (!response.ok) {
    throw new Error(`The image answered HTTP ${response.status}.`);
  }
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.startsWith("image/")) {
    throw new Error("The image address did not answer an image.");
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  return { base64: bytes.toBase64(), contentType };
};

export type ImageMirror = {
  readonly errors: readonly string[];
  readonly report: RowImageReport;
};

type ImageOutcome = "created" | "failed" | "linked" | "skipped";

type ImageResult = {
  readonly error: string | null;
  readonly name: string;
  readonly outcome: ImageOutcome;
};

type MirrorContext = {
  readonly listingId: number;
  readonly request: typeof fetch;
  readonly row: EtsySnapshotRow;
  readonly transport: AdminApiTransport;
};

const listingItem = (listingId: number): ItemRef => ({
  item_id: listingId,
  item_type: "listing",
});

const hasListing = (image: SiteImage, listingId: number): boolean =>
  image.items.some(
    (item) => item.item_type === "listing" && item.item_id === listingId,
  );

/** Run one image write and answer its outcome, or the fault that stopped it. */
const outcomeOf = async (
  name: string,
  run: () => Promise<ImageOutcome>,
): Promise<ImageResult> => {
  const result = await attempt(run);
  return "error" in result
    ? { error: result.error, name, outcome: "failed" }
    : { error: null, name, outcome: result.value };
};

/** Set the image's links, then answer the outcome for the report. */
const writeOutcome = async (
  context: MirrorContext,
  imageId: number,
  items: readonly ItemRef[],
  outcome: ImageOutcome,
): Promise<ImageOutcome> => {
  await adminApiWrite(
    context.transport,
    ADMIN_API_RESOURCES.images,
    "update",
    imageId,
    { items: [...items] },
  );
  return outcome;
};

/** Read, create and link one new image. One failed image answers its fault and
 *  does not stop the others. */
const createImage = (
  context: MirrorContext,
  name: string,
  url: string,
  position: number,
): Promise<ImageResult> =>
  outcomeOf(name, async () => {
    const fetched = await fetchEtsyImage(url, context.request);
    const { image } = await adminApiWrite(
      context.transport,
      ADMIN_API_RESOURCES.images,
      "create",
      undefined,
      {
        alt_text: `${cleanListingName(context.row.title)} photograph ${position}`,
        content_type: fetched.contentType,
        file: fetched.base64,
        name,
      },
    );
    return await writeOutcome(
      context,
      image.id,
      [listingItem(context.listingId)],
      "created",
    );
  });

/** Link a stored image to the listing, unless it is linked already. A link
 *  fault leaves the image untouched for the next run. */
const linkImage = (
  context: MirrorContext,
  image: SiteImage,
  name: string,
): Promise<ImageResult> =>
  hasListing(image, context.listingId)
    ? Promise.resolve({ error: null, name, outcome: "skipped" })
    : outcomeOf(
        name,
        async () =>
          await writeOutcome(
            context,
            image.id,
            [...image.items, listingItem(context.listingId)],
            "linked",
          ),
      );

const countOf = (results: readonly ImageResult[], outcome: ImageOutcome) =>
  results.filter((result) => result.outcome === outcome).length;

/** Download, create and link each image of one listing. A fault on one image
 *  does not stop the others. */
export const mirrorImages = async (
  context: MirrorContext,
  images: readonly SiteImage[],
  limit: number,
): Promise<ImageMirror> => {
  const byName = new Map(images.map((image) => [image.name, image]));
  const entries = context.row.images
    .slice(0, limit)
    .map((url, index) => [index + 1, url] as const);
  const results = await mapSequential(
    ([position, url]: readonly [number, string]) => {
      const name = imageName(context.row.id, position);
      const stored = byName.get(name);
      return stored === undefined
        ? createImage(context, name, url, position)
        : linkImage(context, stored, name);
    },
  )(entries);
  return {
    errors: results.flatMap((result) =>
      result.error === null ? [] : [`Image ${result.name}: ${result.error}`],
    ),
    report: {
      created: countOf(results, "created"),
      failed: countOf(results, "failed"),
      linked: countOf(results, "linked"),
      skipped: countOf(results, "skipped"),
    },
  };
};
