import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  applyExifOrientation,
  readJpegOrientation,
} from "#shared/images/exif.ts";
import type { RawImage } from "#shared/images/types.ts";

/** A 3×2 image whose pixels name their position, so every transform's output
 * is readable at a glance: pixel (x, y) is [y*10+x, 0, 0, 255]. */
const wideImage = (): RawImage => ({
  data: new Uint8ClampedArray([
    // Row 0: 0, 1, 2
    0, 0, 0, 255, 1, 0, 0, 255, 2, 0, 0, 255,
    // Row 1: 10, 11, 12
    10, 0, 0, 255, 11, 0, 0, 255, 12, 0, 0, 255,
  ]),
  height: 2,
  width: 3,
});

/** The red channel of every output pixel, row-major. */
const reds = (image: RawImage): number[] =>
  Array.from(image.data).filter((_, index) => index % 4 === 0);

/** One IFD0 entry, laid out the way a camera writes it: tag, type, count,
 * then the inline value. `declaredEntries` is the count the IFD header
 * declares; the table itself always holds the one entry. */
interface ExifEntry {
  count: number;
  declaredEntries?: number;
  tag: number;
  type: number;
  value: number;
}

/** Wrap raw JPEG bytes in a hand-built APP1 Exif segment whose IFD0 carries
 * the given entry, mirroring the layout a camera writes. */
const jpegWithEntry = (entry: ExifEntry): Uint8Array =>
  Uint8Array.from([
    0xff,
    0xd8,
    0xff,
    0xe0,
    0x00,
    0x10,
    0x4a,
    0x46,
    0x49,
    0x46,
    0x00,
    0x01,
    0x01,
    0x00,
    0x00,
    0x01,
    0x00,
    0x01,
    0x00,
    0x00,
    0xff,
    0xe1,
    0x00,
    0x22,
    0x45,
    0x78,
    0x69,
    0x66,
    0x00,
    0x00,
    0x49,
    0x49,
    0x2a,
    0x00,
    0x08,
    0x00,
    0x00,
    0x00,
    (entry.declaredEntries ?? 1) & 0xff,
    (entry.declaredEntries ?? 1) >> 8,
    entry.tag & 0xff,
    entry.tag >> 8,
    entry.type & 0xff,
    entry.type >> 8,
    entry.count,
    0x00,
    0x00,
    0x00,
    entry.value,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0xff,
    0xd9,
  ]);

/** Wrap raw JPEG bytes in a hand-built APP1 Exif segment whose IFD0 carries
 * the given orientation, mirroring what a camera writes. The entry's count
 * field defaults to 1, the value the TIFF specification requires. */
const jpegWithOrientation = (orientation: number, count = 1): Uint8Array =>
  jpegWithEntry({ count, tag: 0x0112, type: 3, value: orientation });

describe("readJpegOrientation", () => {
  it("reads the orientation tag from a little-endian TIFF", () => {
    expect(readJpegOrientation(jpegWithOrientation(6))).toBe(6);
    expect(readJpegOrientation(jpegWithOrientation(1))).toBe(1);
    expect(readJpegOrientation(jpegWithOrientation(8))).toBe(8);
  });

  it("reads a big-endian TIFF", () => {
    const jpeg = jpegWithOrientation(6);
    const app1 = jpeg.indexOf(0x45); // "Exif"
    const tiff = app1 + 6;
    // Rewrite the TIFF block in big-endian byte order: MM, magic 42, IFD0 at
    // offset 8, the same single SHORT orientation entry, value 6.
    jpeg.set(
      Uint8Array.from([
        0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, 0x00, 0x01, 0x01, 0x12,
        0x00, 0x03, 0x00, 0x00, 0x00, 0x01,
        // A SHORT value is left-justified in the 4-byte field: 00 06 here.
        0x00, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      ]),
      tiff,
    );
    expect(readJpegOrientation(jpeg)).toBe(6);
  });

  it("returns 1 for a JPEG without an Exif segment", () => {
    const plain = Uint8Array.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x02, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9,
    ]);
    expect(readJpegOrientation(plain)).toBe(1);
  });

  it("returns 1 for a truncated or malformed Exif payload", () => {
    const truncated = Uint8Array.from([
      0xff, 0xd8, 0xff, 0xe1, 0x00, 0x08, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
      0x49, 0x49, 0xff, 0xd9,
    ]);
    expect(readJpegOrientation(truncated)).toBe(1);
    // An orientation value outside 1–8 is malformed, not a transform.
    expect(readJpegOrientation(jpegWithOrientation(9))).toBe(1);
  });

  it("returns 1 for an orientation entry whose count is not 1", () => {
    // TIFF defines the orientation entry as SHORT with count 1. With any
    // other count the inline field carries no usable value, even when a
    // plausible orientation sits in it.
    expect(readJpegOrientation(jpegWithOrientation(6, 0))).toBe(1);
    expect(readJpegOrientation(jpegWithOrientation(6, 2))).toBe(1);
  });

  it("skips a standalone marker while scanning for Exif", () => {
    // A marker with no length field carries no payload; the scan steps over
    // it and reads the Exif segment behind it.
    const withStandalone = Uint8Array.from([
      0xff,
      0xd8,
      0xff,
      0xd0, // SOI, RST0
      ...jpegWithOrientation(6).subarray(2),
    ]);
    expect(readJpegOrientation(withStandalone)).toBe(6);
  });

  it("returns 1 when the segment chain ends without Exif", () => {
    // The last APPn segment fills the rest of the file exactly, so the scan
    // runs out of segments without meeting an Exif payload.
    const app0Only = Uint8Array.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x12, 0x34,
    ]);
    expect(readJpegOrientation(app0Only)).toBe(1);
  });

  it("returns 1 when the table holds no orientation entry", () => {
    // The first entry names a different tag, so the scan reads on past it
    // and finds nothing.
    expect(
      readJpegOrientation(
        jpegWithEntry({ count: 1, tag: 0x010e, type: 3, value: 6 }),
      ),
    ).toBe(1);
  });

  it("returns 1 when the entry table is truncated", () => {
    // The header declares two entries; the table holds one non-matching one,
    // so the second entry would run past the segment's end.
    expect(
      readJpegOrientation(
        jpegWithEntry({
          count: 1,
          declaredEntries: 2,
          tag: 0x010e,
          type: 3,
          value: 6,
        }),
      ),
    ).toBe(1);
  });

  it("clamps a huge declared entry count on a short payload", () => {
    expect(
      readJpegOrientation(
        jpegWithEntry({
          count: 1,
          declaredEntries: 0xffff,
          tag: 0x010e,
          type: 3,
          value: 6,
        }),
      ),
    ).toBe(1);
  });

  it("returns 1 when the IFD offset runs past the TIFF payload", () => {
    const badOffset = Uint8Array.from([
      0xff, 0xd8, 0xff, 0xe1, 0x00, 0x10, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
      0x49, 0x49, 0x2a, 0x00, 0x64, 0x00, 0x00, 0x00, 0xff, 0xd9,
    ]);
    expect(readJpegOrientation(badOffset)).toBe(1);
  });

  it("returns 1 for an orientation entry whose type is not SHORT", () => {
    // TIFF defines the orientation entry as SHORT; a LONG entry's inline
    // field means something else, so the tag reads as unusable.
    expect(
      readJpegOrientation(
        jpegWithEntry({ count: 1, tag: 0x0112, type: 4, value: 6 }),
      ),
    ).toBe(1);
  });

  it("returns 1 once the scan starts, with no Exif ahead of it", () => {
    const scanFirst = Uint8Array.from([
      0xff, 0xd8, 0xff, 0xda, 0x00, 0x04, 0x01, 0x02, 0x03, 0x00, 0xff, 0xe1,
      0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x49, 0x49,
    ]);
    expect(readJpegOrientation(scanFirst)).toBe(1);
  });
});

describe("applyExifOrientation", () => {
  it("returns the input unchanged for orientation 1", () => {
    const image = wideImage();
    expect(applyExifOrientation(image, 1)).toBe(image);
  });

  it("mirrors left-right for orientation 2", () => {
    expect(reds(applyExifOrientation(wideImage(), 2))).toEqual([
      2, 1, 0, 12, 11, 10,
    ]);
  });

  it("rotates 180° for orientation 3", () => {
    expect(reds(applyExifOrientation(wideImage(), 3))).toEqual([
      12, 11, 10, 2, 1, 0,
    ]);
  });

  it("mirrors top-bottom for orientation 4", () => {
    expect(reds(applyExifOrientation(wideImage(), 4))).toEqual([
      10, 11, 12, 0, 1, 2,
    ]);
  });

  it("transposes across the main diagonal for orientation 5", () => {
    const out = applyExifOrientation(wideImage(), 5);
    expect(out.width).toBe(2);
    expect(out.height).toBe(3);
    expect(reds(out)).toEqual([0, 10, 1, 11, 2, 12]);
  });

  it("rotates 90° clockwise for orientation 6", () => {
    const out = applyExifOrientation(wideImage(), 6);
    expect(out.width).toBe(2);
    expect(out.height).toBe(3);
    // Top-left (0) ends top-right: the upright view of a camera that held
    // the camera sideways.
    expect(reds(out)).toEqual([10, 0, 11, 1, 12, 2]);
  });

  it("mirrors across the anti-diagonal for orientation 7", () => {
    const out = applyExifOrientation(wideImage(), 7);
    expect(out.width).toBe(2);
    expect(out.height).toBe(3);
    expect(reds(out)).toEqual([12, 2, 11, 1, 10, 0]);
  });

  it("rotates 90° counter-clockwise for orientation 8", () => {
    const out = applyExifOrientation(wideImage(), 8);
    expect(out.width).toBe(2);
    expect(out.height).toBe(3);
    expect(reds(out)).toEqual([2, 12, 1, 11, 0, 10]);
  });
});
