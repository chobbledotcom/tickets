/** Image downloads for the Etsy importer.
 *
 *  The snapshot is local input and may have been edited. Only HTTPS addresses
 *  on Etsy's image hosts are fetched. A failed or non-image answer is a row
 *  fault, never a stored image.
 */

import { isSafeServerFetchUrl } from "#shared/url-safety.ts";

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
