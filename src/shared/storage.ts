/**
 * Bunny CDN storage integration for uploaded images and listing attachments.
 * Uses @bunny.net/storage-sdk to upload/delete files.
 * Only enabled when STORAGE_ZONE_NAME and STORAGE_ZONE_KEY env vars are set.
 * Files are encrypted with DB_ENCRYPTION_KEY before upload.
 */

import { decryptBytes, encryptBytes } from "#crypto/encryption.ts";
import { concatBytes } from "#crypto/utils.ts";
import { lazyRef, once } from "#fp";
import { getEnv } from "#shared/env.ts";
import { formatBytes } from "#shared/format-units.ts";
import {
  canDecodeImageMime,
  type DecodableMime,
  IMAGE_FORMATS,
  IMAGE_MIMES,
  type ImageMime,
} from "#shared/images/formats.ts";
import type { ImageTargetTranscoder } from "#shared/images/transcode.ts";
import { MAX_ATTACHMENT_SIZE, MAX_IMAGE_SIZE } from "#shared/limits.ts";
import { sortByName } from "#shared/name-order.ts";
import { createScopedValue } from "#shared/request-scoped.ts";
import { listBunnyDir } from "#shared/storage/bunny-listing.ts";
import { streamChunks } from "#shared/stream-chunks.ts";
import { countExternalSubrequest } from "#shared/subrequest-budget.ts";
import { getDeleteOverride } from "#shared/test-overrides.ts";

interface StorageConfig {
  /** Local storage path override for tests. Empty disables local storage. */
  localPath?: string;
  zoneKey: string;
  zoneName: string;
}

// Suite-level storage config for tests (layered below runWithStorageConfig).
const [getTestStorageConfig, storageConfigRef] = lazyRef<StorageConfig | null>(
  () => null,
);

/** Test-supplied storage config: call scope, suite default, or null (env). */
const configOverride = createScopedValue<StorageConfig | null>(
  getTestStorageConfig,
);

/** Run `fn` with an isolated storage configuration (test-only). */
export const runWithStorageConfig = <T>(
  config: StorageConfig,
  fn: () => T,
): T => configOverride.run(config, fn);

/** Set the suite-level storage config for tests (registered in ALLOWED_TEST_HOOKS). */
export function setStorageConfigForTest(config: StorageConfig | null): void {
  storageConfigRef(config);
}

/** Read storage config from call scope, suite default, or environment. */
const getStorageConfig = (): StorageConfig => {
  const ctx = configOverride.read();
  if (ctx) return ctx;
  return {
    zoneKey: getEnv("STORAGE_ZONE_KEY") || "",
    zoneName: getEnv("STORAGE_ZONE_NAME") || "",
  };
};

/** Effective local storage path, or null when unconfigured or disabled. */
const getLocalStoragePath = (): string | null => {
  const ctx = configOverride.read();
  if (ctx && "localPath" in ctx) {
    return ctx.localPath || null;
  }
  return getEnv("LOCAL_STORAGE_PATH") || null;
};
const EXT_TO_MIME = Object.fromEntries(
  IMAGE_MIMES.map((mime) => [IMAGE_FORMATS[mime].extension, mime]),
) as Record<string, ImageMime>;

/**
 * Returns which storage backend is active: "bunny", "local", or "none".
 */
export const getStorageBackend = (): "bunny" | "local" | "none" => {
  const config = getStorageConfig();
  if (config.zoneName && config.zoneKey) return "bunny";
  if (getLocalStoragePath()) return "local";
  return "none";
};

/**
 * Check if image storage is enabled (Bunny CDN or local filesystem).
 */
export const isStorageEnabled = (): boolean => getStorageBackend() !== "none";

/** Name of the configured Bunny storage zone, or null when Bunny is not the
 * active backend. Shown to operators so they can tell which zone a page reads. */
export const storageZoneName = (): string | null =>
  getStorageBackend() === "bunny" ? getStorageConfig().zoneName : null;

/**
 * Get the MIME type for an image filename from its extension.
 */
export const getMimeTypeFromFilename = (filename: string): ImageMime | null => {
  const dotIndex = filename.lastIndexOf(".");
  if (dotIndex === -1) return null;
  return EXT_TO_MIME[filename.slice(dotIndex)] || null;
};

/**
 * Detect the actual image type from magic bytes.
 * Returns the MIME type if matched, null otherwise.
 */
export const detectImageType = (data: Uint8Array): ImageMime | null => {
  for (const mime of IMAGE_MIMES) {
    const { magic } = IMAGE_FORMATS[mime];
    const matches = magic.every(
      ({ bytes, offset }) =>
        data.length >= offset + bytes.length &&
        bytes.every((byte, index) => data[offset + index] === byte),
    );
    if (matches) {
      return mime;
    }
  }
  return null;
};

/** Image validation error */
export type ImageValidationError =
  | "too_large"
  | "invalid_type"
  | "invalid_content";

/** Image validation result */
export type ImageValidationResult =
  | { valid: true; detectedType: DecodableMime }
  | { valid: false; error: ImageValidationError };

/** Validate image size, declared MIME type, and magic bytes. */
export const validateImage = (
  data: Uint8Array,
  contentType: string,
): ImageValidationResult => {
  if (data.byteLength > MAX_IMAGE_SIZE) {
    return { error: "too_large", valid: false };
  }

  if (!canDecodeImageMime(contentType)) {
    return { error: "invalid_type", valid: false };
  }

  const detectedType = detectImageType(data);
  if (!detectedType || !canDecodeImageMime(detectedType)) {
    return { error: "invalid_content", valid: false };
  }

  return { detectedType, valid: true };
};

/** User-facing messages for image validation errors */
export const IMAGE_ERROR_MESSAGES: Record<ImageValidationError, string> = {
  invalid_content: "File does not appear to be a valid image",
  invalid_type: "Image must be a JPEG, PNG, or WebP file",
  too_large: `Image exceeds the ${formatBytes(MAX_IMAGE_SIZE)} size limit`,
};

/** Generate a random `.webp` filename. Every uploaded image is transcoded to
 * WebP, so stored image variants always carry the `.webp` extension. */
export const generateWebpFilename = (): string => `${crypto.randomUUID()}.webp`;

/** Write encrypted bytes to local storage, creating parent directories. */
const localWrite = async (
  data: Uint8Array,
  filename: string,
): Promise<void> => {
  const path = `${getLocalStoragePath() as string}/${filename}`;
  await Deno.mkdir(path.slice(0, path.lastIndexOf("/")), { recursive: true });
  await Deno.writeFile(path, data);
};

/** Read encrypted bytes from the local storage directory. Returns null if missing. */
const localRead = async (filename: string): Promise<Uint8Array | null> => {
  const dir = getLocalStoragePath() as string;
  try {
    return await Deno.readFile(`${dir}/${filename}`);
  } catch (err) {
    if (err instanceof Deno.errors.NotFound) return null;
    throw err;
  }
};

/** Remove a file from the local storage directory */
const localRemove = async (filename: string): Promise<void> => {
  const dir = getLocalStoragePath() as string;
  await Deno.remove(`${dir}/${filename}`);
};

/** Lazily load the Bunny storage SDK on first Bunny operation. */
const loadStorageSdk = once(() => import("@bunny.net/storage-sdk"));

/** Connect to the Bunny storage zone and return the zone and SDK handle. */
const connectZone = async () => {
  const config = getStorageConfig();
  if (!config.zoneName || !config.zoneKey) {
    throw new Error(
      "Storage is not configured. Set STORAGE_ZONE_NAME and STORAGE_ZONE_KEY for Bunny CDN, or LOCAL_STORAGE_PATH for local storage.",
    );
  }
  const sdk = await loadStorageSdk();
  const sz = sdk.zone.connect_with_accesskey(
    sdk.regions.StorageRegion.Falkenstein,
    config.zoneName,
    config.zoneKey,
  );
  return { sdk, sz };
};

/** Upload raw bytes to storage, routing to local or Bunny based on config */
export const uploadRaw = async (
  data: Uint8Array,
  filename: string,
): Promise<string> => {
  if (getLocalStoragePath() !== null) {
    await localWrite(data, filename);
    return filename;
  }
  const { sdk, sz } = await connectZone();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(data);
      controller.close();
    },
  });
  countExternalSubrequest("storage upload");
  await sdk.file.upload(sz, `/${filename}`, stream as never, {
    contentType: "application/octet-stream",
  });
  return filename;
};

/** Encrypt and upload bytes */
const encryptAndUpload = async (
  data: Uint8Array,
  filename: string,
): Promise<string> => uploadRaw(await encryptBytes(data), filename);

/** Transcode an uploaded image to WebP for each target. Codec wasm loads lazily. */
export const uploadImageTargets: ImageTargetTranscoder<string[]> = async (
  data,
  mime,
  targets,
) => {
  const { transcodeToWebp } = await import("#shared/images/transcode.ts");
  const variants = await transcodeToWebp(data, mime, targets);
  return Promise.all(
    variants.map((bytes) => encryptAndUpload(bytes, generateWebpFilename())),
  );
};

/**
 * Collect a ReadableStream into a single Uint8Array.
 */
const collectStream = async (
  stream: ReadableStream<Uint8Array>,
): Promise<Uint8Array> => {
  const chunks: Uint8Array[] = [];
  for await (const value of streamChunks(stream)) {
    chunks.push(value);
  }
  return concatBytes(chunks);
};

/** Check if an error is a storage SDK "file not found" error */
const isFileNotFound = (err: Error): boolean =>
  err.message.startsWith("File not found:");

/** Download raw bytes from storage. Returns null if the file does not exist. */
export const downloadRaw = async (
  filename: string,
): Promise<Uint8Array | null> => {
  if (getLocalStoragePath() !== null) {
    return localRead(filename);
  }
  try {
    const { sdk, sz } = await connectZone();
    countExternalSubrequest("storage download");
    const { stream } = await sdk.file.download(sz, `/${filename}`);
    return collectStream(stream as ReadableStream<Uint8Array>);
  } catch (err) {
    if (isFileNotFound(err as Error)) return null;
    throw err;
  }
};

/**
 * Download and decrypt a file.
 * Returns the decrypted bytes, or null if the file does not exist.
 */
export const downloadImage = async (
  filename: string,
): Promise<Uint8Array | null> => {
  const encrypted = await downloadRaw(filename);
  if (encrypted === null) return null;
  return decryptBytes(encrypted);
};

/**
 * Delete a file, routing to local or Bunny based on config.
 */
export const deleteFile = async (filename: string): Promise<void> => {
  const override = getDeleteOverride();
  if (override) throw override;
  if (getLocalStoragePath() !== null) {
    await localRemove(filename);
    return;
  }
  const { sdk, sz } = await connectZone();
  countExternalSubrequest("storage delete");
  await sdk.file.remove(sz, `/${filename}`);
};

export { MAX_ATTACHMENT_SIZE };

/** Attachment validation error. */
export type AttachmentValidationError = "too_large";

/** Attachment validation result */
export type AttachmentValidationResult =
  | { valid: true }
  | { valid: false; error: AttachmentValidationError };

/**
 * Validate an attachment file: check size only (any file type allowed).
 */
export const validateAttachment = (
  data: Uint8Array,
): AttachmentValidationResult =>
  data.byteLength > MAX_ATTACHMENT_SIZE
    ? { error: "too_large", valid: false }
    : { valid: true };

/** User-facing messages for attachment validation errors */
export const ATTACHMENT_ERROR_MESSAGES: Record<
  AttachmentValidationError,
  string
> = {
  too_large: `Attachment exceeds the ${formatBytes(
    MAX_ATTACHMENT_SIZE,
  )} size limit`,
};

/** Extract the basename from a path (handles both forward and backslash separators) */
export const getBasename = (name: string): string =>
  name.split(/[/\\]/).pop() as string;

/** Strip a path's basename down with each `[pattern, replacement]` rule in
 * turn, falling back to "file" when nothing is left. Shared by every filename
 * sanitiser — each supplies its own character rules. */
export const sanitizeBasename = (
  name: string,
  ...rules: [RegExp, string][]
): string => {
  const cleaned = rules.reduce(
    (basename, [pattern, replacement]) =>
      basename.replace(pattern, replacement),
    getBasename(name),
  );
  return cleaned || "file";
};

/** Sanitize a filename for use in CDN storage (strip path, collapse whitespace) */
const sanitizeFilename = (name: string): string =>
  sanitizeBasename(name, [/[^a-zA-Z0-9._-]/g, "_"]);

/** Generate a random CDN filename preserving the original name for readability */
export const generateAttachmentFilename = (originalName: string): string =>
  `${crypto.randomUUID()}-${sanitizeFilename(originalName)}`;

/** Encrypt and upload an attachment under `filename`. */
export const uploadAttachment = (
  data: Uint8Array,
  filename: string,
): Promise<string> => encryptAndUpload(data, filename);

/** Read directory entries, or return an empty list when absent. */
const readDirSafe = async (dir: string): Promise<Deno.DirEntry[]> => {
  try {
    return await Array.fromAsync(Deno.readDir(dir));
  } catch {
    return [];
  }
};

/** A stored file with its name and size in bytes. */
export type StorageFileMeta = { name: string; size: number };

/** Split a listing prefix into directory and leaf-name filter components. */
const splitListingPrefix = (
  prefix: string,
): { dir: string; namePrefix: string } => {
  const slash = prefix.lastIndexOf("/");
  return slash === -1
    ? { dir: "", namePrefix: prefix }
    : { dir: prefix.slice(0, slash + 1), namePrefix: prefix.slice(slash + 1) };
};

/** List stored files (name and size) matching a path prefix, sorted by name. */
export const listFilesWithMeta = async (
  prefix: string,
): Promise<StorageFileMeta[]> => {
  const { dir, namePrefix } = splitListingPrefix(prefix);
  if (getLocalStoragePath() !== null) {
    const base = `${getLocalStoragePath() as string}/${dir}`;
    const entries = await readDirSafe(base);
    const files = await Promise.all(
      entries
        .filter((e) => e.isFile && e.name.startsWith(namePrefix))
        .map(async (e) => ({
          name: `${dir}${e.name}`,
          size: (await Deno.stat(`${base}${e.name}`)).size,
        })),
    );
    return sortByName(files);
  }
  const config = getStorageConfig();
  const items = await listBunnyDir(
    config.zoneName,
    config.zoneKey,
    dir,
    prefix,
  );
  return sortByName(
    items
      // Bunny lists directories alongside files; keep only files so per-site
      // backup folders don't surface as entries (the local backend filters to
      // isFile for the same reason).
      .filter((item) => !item.IsDirectory)
      .map((item) => ({
        name: String(item.ObjectName || ""),
        size: Number(item.Length) || 0,
      }))
      .filter((f) => f.name !== "" && f.name.startsWith(namePrefix))
      .map((f) => ({ name: `${dir}${f.name}`, size: f.size })),
  );
};

/** List files in storage matching a prefix (names only), sorted by name. */
export const listFiles = async (prefix: string): Promise<string[]> =>
  (await listFilesWithMeta(prefix)).map((f) => f.name);
