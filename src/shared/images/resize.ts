// effects: pure
/**
 * The pipeline only ever shrinks, so it uses an *area average* filter. A
 * bilinear sample drops detail and shimmers on a large reduction.
 *
 * Colours are averaged premultiplied by alpha, then un-premultiplied, so a
 * transparent pixel's arbitrary colour never bleeds into its neighbours. A
 * fully-opaque image reduces to a plain per-channel mean.
 */

import { range } from "#fp";
import type { RawImage } from "./types.ts";

type RgbaPixel = [number, number, number, number];

/** One axis of a destination cell's source footprint: the fractional span
 * `[start, end)` the cell covers, and the whole source pixels inside it. */
interface Footprint {
  end: number;
  pixels: number[];
  start: number;
}

/** Every destination cell's source footprint along one axis, computed once so
 * the per-pixel loop never rebuilds the same pixel lists. */
const axisFootprints = (dstSize: number, srcSize: number): Footprint[] => {
  const scale = srcSize / dstSize;
  return range(0, dstSize).map((cell) => {
    const start = cell * scale;
    const end = (cell + 1) * scale;
    return {
      end,
      pixels: range(Math.floor(start), Math.min(srcSize, Math.ceil(end))),
      start,
    };
  });
};

interface PixelSums {
  a: number;
  b: number;
  g: number;
  r: number;
  w: number;
}

const ZERO_SUMS: PixelSums = { a: 0, b: 0, g: 0, r: 0, w: 0 };

const addPixelSample = (
  sums: PixelSums,
  view: DataView,
  offset: number,
  weight: number,
): PixelSums => {
  const alpha = view.getUint8(offset + 3);
  const alphaWeight = (alpha / 255) * weight;
  return {
    a: sums.a + alpha * weight,
    b: sums.b + view.getUint8(offset + 2) * alphaWeight,
    g: sums.g + view.getUint8(offset + 1) * alphaWeight,
    r: sums.r + view.getUint8(offset) * alphaWeight,
    w: sums.w + weight,
  };
};

const overlapOf = (footprint: Footprint, pixel: number): number =>
  Math.min(footprint.end, pixel + 1) - Math.max(footprint.start, pixel);

/** Calculate one destination pixel from its exact source footprint. */
const areaAveragePixel = (
  view: DataView,
  width: number,
  column: Footprint,
  row: Footprint,
): RgbaPixel => {
  const sums = row.pixels.reduce((rowSums, sy) => {
    const wy = overlapOf(row, sy);
    return column.pixels.reduce(
      (colSums, sx) =>
        addPixelSample(
          colSums,
          view,
          (sy * width + sx) * 4,
          overlapOf(column, sx) * wy,
        ),
      rowSums,
    );
  }, ZERO_SUMS);

  const averageAlpha = sums.a / sums.w;
  const alphaFraction = averageAlpha / 255;
  const alphaByte = Math.round(averageAlpha);
  return alphaFraction > 0
    ? [
        Math.round(sums.r / sums.w / alphaFraction),
        Math.round(sums.g / sums.w / alphaFraction),
        Math.round(sums.b / sums.w / alphaFraction),
        alphaByte,
      ]
    : [0, 0, 0, alphaByte];
};

/**
 * Downscale `src` to exactly `dstW`×`dstH` using an area-average filter.
 * Requires a reduction (`dstW <= src.width`, `dstH <= src.height`) — the only
 * mode the pipeline uses. Under that contract, every source pixel in the
 * scanned `[ix0,ix1)`×`[iy0,iy1)` footprint overlaps the destination cell.
 * Each weight is positive and total weight is non-zero, so no zero-overlap
 * guard is needed.
 */
export const resizeAreaAverage = (
  src: RawImage,
  dstW: number,
  dstH: number,
): RawImage => {
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  const view = new DataView(
    src.data.buffer,
    src.data.byteOffset,
    src.data.byteLength,
  );
  const columns = axisFootprints(dstW, src.width);
  const rows = axisFootprints(dstH, src.height);

  for (const [dy, row] of rows.entries()) {
    for (const [dx, column] of columns.entries()) {
      // single-assignment-ignore: writes averaged RGBA pixel into output buffer
      out.set(
        areaAveragePixel(view, src.width, column, row),
        (dy * dstW + dx) * 4,
      );
    }
  }

  return { data: out, height: dstH, width: dstW };
};

/**
 * Cap an image's width at `maxWidth`, preserving aspect ratio. Images already
 * within the cap are returned unchanged and never upscaled. Wider images are
 * area-averaged down, with height scaled proportionally (floored at 1px).
 */
export const resizeToMaxWidth = (
  image: RawImage,
  maxWidth: number,
): RawImage => {
  if (image.width <= maxWidth) return image;
  const dstH = Math.max(1, Math.round((image.height * maxWidth) / image.width));
  return resizeAreaAverage(image, maxWidth, dstH);
};
