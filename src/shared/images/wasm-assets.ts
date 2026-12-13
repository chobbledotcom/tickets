// effects: pure
/* jscpd:ignore-start -- static WASM codec asset manifest */
const SPECIFIERS = {
  jpegDec: "@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm",
  pngDec: "@jsquash/png/codec/pkg/squoosh_png_bg.wasm",
  webpDec: "@jsquash/webp/codec/dec/webp_dec.wasm",
  webpEncSimd: "@jsquash/webp/codec/enc/webp_enc_simd.wasm",
} as const;
/* jscpd:ignore-end */

type ExportName = keyof typeof SPECIFIERS;

export const ASSETS: readonly { exportName: ExportName; specifier: string }[] =
  (Object.entries(SPECIFIERS) as [ExportName, string][]).map(
    ([exportName, specifier]) => ({ exportName, specifier }),
  );

export const readAsset = (exportName: ExportName): Uint8Array =>
  Deno.readFileSync(new URL(import.meta.resolve(SPECIFIERS[exportName])));
