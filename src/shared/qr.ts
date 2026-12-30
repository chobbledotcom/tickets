/**
 * QR code generation: SVG for a page or a file, PNG for an email body.
 * Uses uqr (zero-dep, ESM, ~4KB)
 */

import { encode, renderSVG } from "uqr";
import { knownPart, projectPart, readPart } from "#db/fill-together.ts";
import { listingQuestionsPart } from "#db/questions/queries.ts";
import { range } from "#fp";
import type { RawImage } from "#shared/images/types.ts";
import { parseListingFields } from "#shared/listings/fields.ts";
import type { ListingWithCount } from "#types";

/**
 * Generate an SVG string for a QR code encoding the given text.
 * Returns a complete <svg> element suitable for inline embedding.
 */
export const generateQrSvg = (text: string): string =>
  renderSVG(text, { border: 1 });

/** Pixels per QR module in the PNG a message body carries. */
const QR_MODULE_SCALE = 8;
const MODULE_OFFSETS = range(0, QR_MODULE_SCALE);
const DARK = 0;
const LIGHT = 255;

/** Mark the pixels of one dark module. */
const paintModule = (
  data: Uint8ClampedArray,
  side: number,
  x: number,
  y: number,
): void => {
  for (const dy of MODULE_OFFSETS) {
    for (const dx of MODULE_OFFSETS) {
      const pixel =
        ((y * QR_MODULE_SCALE + dy) * side + x * QR_MODULE_SCALE + dx) * 4;
      // single-assignment-ignore: Writes red channel into QR pixel buffer.
      data[pixel] = DARK;
      // single-assignment-ignore: Writes green channel into QR pixel buffer.
      data[pixel + 1] = DARK;
      // single-assignment-ignore: Writes blue channel into QR pixel buffer.
      data[pixel + 2] = DARK;
    }
  }
};

/** Draw each QR module as a square of pixels. */
const qrPixels = (modules: ReadonlyArray<readonly boolean[]>): RawImage => {
  const side = modules.length * QR_MODULE_SCALE;
  // single-assignment-ignore: Initializes QR pixel buffer to white pixels.
  const data = new Uint8ClampedArray(side * side * 4).fill(LIGHT);
  for (const [y, row] of modules.entries()) {
    for (const [x, dark] of row.entries()) {
      if (dark) paintModule(data, side, x, y);
    }
  }
  return { data, height: side, width: side };
};

/** Render a QR code as a PNG, for a mail reader that cannot draw SVG.
 * A static import compiles the image codecs on every page that draws a QR,
 * so the codecs load at the first PNG only. */
export const qrPng = async (text: string): Promise<Uint8Array> => {
  const { encodePng } = await import("#shared/images/codecs.ts");
  return encodePng(qrPixels(encode(text, { border: 1 }).data));
};

type CheckoutListing = Pick<ListingWithCount, "id" | "fields">;

/** A contact field rules out direct checkout without a question check. */
export const directCheckoutPart = (listing: CheckoutListing) =>
  parseListingFields(listing.fields).length > 0
    ? knownPart(false)
    : projectPart(
        listingQuestionsPart(listing.id),
        (rows) => rows.length === 0,
      );

export const listingSupportsDirectCheckout = (listing: CheckoutListing) =>
  readPart(directCheckoutPart(listing));
