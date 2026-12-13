// effects: pure
/**
 * Development and tests read the `.wasm` sidecars from the npm packages. A
 * single-file deploy bundle has no filesystem, so THE BUILD REPLACES THIS
 * MODULE with base64 literals from the same sidecars.
 *
 * Either way the exported interface is identical, and the getters are lazy, so
 * importing this module does no filesystem work until a codec initialises.
 */

import { readAsset } from "./wasm-assets.ts";

/* jscpd:ignore-start -- declarative WASM getter exports */
/** mozjpeg decoder (JPEG → RGBA). */
export const jpegDec = (): Uint8Array => readAsset("jpegDec");

/** squoosh PNG decoder (PNG → RGBA). */
export const pngDec = (): Uint8Array => readAsset("pngDec");

/** libwebp decoder (WebP → RGBA). */
export const webpDec = (): Uint8Array => readAsset("webpDec");

/** libwebp SIMD encoder (RGBA → WebP). */
export const webpEncSimd = (): Uint8Array => readAsset("webpEncSimd");
/* jscpd:ignore-end */
