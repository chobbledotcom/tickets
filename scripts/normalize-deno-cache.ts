/**
 * Strip volatile registry and cache metadata from a Deno cache directory so
 * Nix fixed-output derivations produce a stable hash for a locked tree.
 */

import * as v from "valibot";
import { guardFor } from "#shared/validation/guard.ts";
import { removeTreeIfPresent } from "./cleanup.ts";
import { namesInDirectory } from "./not-found.ts";

/* jscpd:ignore-start -- static volatile cache filenames, not code */
const VOLATILE_ENTRIES = [
  "dep_analysis_cache_v2",
  "dep_analysis_cache_v2-shm",
  "dep_analysis_cache_v2-wal",
  "gen",
  "latest.txt",
  "node_analysis_cache_v2",
  "node_analysis_cache_v2-shm",
  "node_analysis_cache_v2-wal",
  "node_compat_bin",
  "v8_code_cache_v2",
  "v8_code_cache_v2-shm",
  "v8_code_cache_v2-wal",
];
/* jscpd:ignore-end */

const METADATA_MARKER = "\n// denoCacheMetadata=";
const KEPT_HEADERS = ["content-type", "location"] as const;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const isJsonObject = guardFor(v.record(v.string(), v.unknown()));

const canonicalJson = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (!isJsonObject(value)) return value;
  const sorted = Object.keys(value)
    .toSorted()
    .map((key) => [key, canonicalJson(value[key])] as const);
  return Object.fromEntries(sorted);
};

const normalizeRegistryFile = async (
  dir: string,
  filePath: string,
): Promise<void> => {
  const installed = new Set(
    await namesInDirectory(dir, (entry) => entry.isDirectory),
  );
  const parsed: unknown = JSON.parse(await Deno.readTextFile(filePath));
  if (!isJsonObject(parsed) || !isJsonObject(parsed.versions)) return;
  const keptVersions = Object.entries(parsed.versions).filter(([version]) =>
    installed.has(version),
  );
  const normalized = canonicalJson({
    name: parsed.name,
    versions: Object.fromEntries(keptVersions),
  });
  await Deno.writeTextFile(filePath, JSON.stringify(normalized));
};

const normalizeRemoteMetadata = (rawJson: string): string | null => {
  const parsed: unknown = JSON.parse(rawJson);
  if (!isJsonObject(parsed) || typeof parsed.url !== "string") return null;
  const rawHeaders = isJsonObject(parsed.headers) ? parsed.headers : {};
  const headers = Object.fromEntries(
    KEPT_HEADERS.flatMap((name) => {
      const value = rawHeaders[name];
      return typeof value === "string" ? [[name, value]] : [];
    }),
  );
  return JSON.stringify(canonicalJson({ headers, time: 0, url: parsed.url }));
};

const normalizeRemoteFile = async (filePath: string): Promise<void> => {
  const bytes = await Deno.readFile(filePath);
  const text = decoder.decode(bytes);
  const markerIndex = text.lastIndexOf(METADATA_MARKER);
  if (markerIndex < 0) return;
  const normalized = normalizeRemoteMetadata(
    text.slice(markerIndex + METADATA_MARKER.length),
  );
  if (normalized === null) return;
  const trailerOffset =
    bytes.byteLength - encoder.encode(text.slice(markerIndex)).byteLength;
  const trailer = encoder.encode(`${METADATA_MARKER}${normalized}`);
  const merged = new Uint8Array(trailerOffset + trailer.byteLength);
  // single-assignment-ignore: stitch binary body with canonical trailer bytes
  merged.set(bytes.subarray(0, trailerOffset), 0);
  // single-assignment-ignore: append canonical trailer bytes after body
  merged.set(trailer, trailerOffset);
  await Deno.writeFile(filePath, merged);
};

const walkFiles = async (
  dir: string,
  onFile: (dir: string, name: string, path: string) => Promise<void>,
): Promise<void> => {
  const files = await namesInDirectory(dir, (entry) => entry.isFile);
  for (const name of files) await onFile(dir, name, `${dir}/${name}`);
  const subdirs = await namesInDirectory(dir, (entry) => entry.isDirectory);
  for (const name of subdirs) await walkFiles(`${dir}/${name}`, onFile);
};

const main = async (): Promise<void> => {
  const cacheDir = Deno.args[0];
  if (!cacheDir) {
    throw new Error("Usage: normalize-deno-cache.ts <deno-cache-dir>");
  }
  await walkFiles(`${cacheDir}/npm`, async (dir, name, path) => {
    if (name === "registry.json") await normalizeRegistryFile(dir, path);
    else if (name.startsWith(".scripts-warned-")) await Deno.remove(path);
  });
  await walkFiles(`${cacheDir}/remote`, (_dir, _name, path) =>
    normalizeRemoteFile(path),
  );
  await Promise.all(
    VOLATILE_ENTRIES.map((name) => removeTreeIfPresent(`${cacheDir}/${name}`)),
  );
};

if (import.meta.main) await main();
