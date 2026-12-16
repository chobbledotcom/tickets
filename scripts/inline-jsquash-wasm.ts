import { encodeBase64 } from "jsr:@std/encoding@^1.0.0/base64";
import { join } from "@std/path";
import type { OnLoadResult, OnResolveResult, Plugin } from "esbuild";
import { map } from "#fp";
import { normalizePath } from "#scripts/path.ts";
import { ASSETS, readAsset } from "#shared/images/wasm-assets.ts";
import { projectRoot } from "./project-root.ts";
import { STATIC_CDN_REQUEST_TIMEOUT_MS } from "./static-cdn.ts";

type ExportAsset = Pick<(typeof ASSETS)[number], "exportName">;

export const wasmFilename = (asset: ExportAsset): string =>
  `${asset.exportName}.wasm`;

const IMAGES_DIR = join(projectRoot, "src", "shared", "images");
const NAMESPACE = "inline-jsquash-wasm";

export const isBytesImport = (
  path: string,
  resolveDir: string,
  imagesDir: string,
): boolean => {
  const modulePath = normalizePath(path);
  const importerDir = normalizePath(resolveDir);
  const expectedDir = normalizePath(imagesDir);
  return [
    modulePath === "#shared/images/wasm-bytes.ts",
    modulePath.endsWith("/src/shared/images/wasm-bytes.ts"),
    modulePath === "./wasm-bytes.ts" && importerDir === expectedDir,
  ].some(Boolean);
};

export const buildModule = <Entry extends ExportAsset>(
  assets: readonly Entry[],
  readBytes: (asset: Entry) => Uint8Array,
): string => {
  const lines = [
    "const b64ToBytes = (b64) => {",
    "  const bin = atob(b64);",
    "  const out = new Uint8Array(bin.length);",
    "  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);",
    "  return out;",
    "};",
  ];
  const assetLines = assets.flatMap((asset) => {
    const b64 = encodeBase64(readBytes(asset));
    return [
      `const ${asset.exportName}Bytes = b64ToBytes(${JSON.stringify(b64)});`,
      `export const ${asset.exportName} = () => ${asset.exportName}Bytes;`,
    ];
  });
  return [...lines, ...assetLines].join(";");
};

export const buildPackageModule = (): string =>
  buildModule(ASSETS, (asset) => readAsset(asset.exportName));

export const buildRemoteModule = <Entry extends ExportAsset>(
  assets: readonly Entry[],
  urls: Record<string, string>,
): string => {
  const lines = [
    "const load = async (url) => {",
    `  const response = await fetch(url, { signal: AbortSignal.timeout(${STATIC_CDN_REQUEST_TIMEOUT_MS}) });`,
    '  if (!response.ok) throw new Error("Failed to load image codec " + url + ": HTTP " + response.status);',
    "  return new Uint8Array(await response.arrayBuffer());",
    "};",
  ];
  const exports = map((asset: Entry) => {
    const filename = wasmFilename(asset);
    const url = urls[filename];
    if (!url) throw new Error(`Missing published WASM URL for ${filename}`);
    return `export const ${asset.exportName} = () => load(${JSON.stringify(url)});`;
  })([...assets]);
  return [...lines, ...exports].join(";");
};

export const createPlugin = (
  moduleSource: () => string | Promise<string>,
): Plugin => ({
  name: NAMESPACE,
  setup(build) {
    build.onResolve(
      { filter: /(^\.\/wasm-bytes\.ts$|images\/wasm-bytes\.ts$)/ },
      (args): OnResolveResult | undefined =>
        isBytesImport(args.path, args.resolveDir, IMAGES_DIR)
          ? { namespace: NAMESPACE, path: args.path }
          : undefined,
    );
    build.onLoad(
      { filter: /.*/, namespace: NAMESPACE },
      async (): Promise<OnLoadResult> => ({
        contents: await moduleSource(),
        loader: "ts",
      }),
    );
  },
});

export const inlineWasmPlugin = createPlugin(buildPackageModule);
