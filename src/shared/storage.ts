/**
 * Bunny CDN storage integration for uploaded images and listing attachments.
 * Uses @bunny.net/storage-sdk to upload/delete files.
 * Only enabled when STORAGE_ZONE_NAME and STORAGE_ZONE_KEY env vars are set.
 * Files are encrypted with DB_ENCRYPTION_KEY before upload.
 */

import { decryptBytes, encryptBytes } from "#crypto/encryption.ts";
import { concatBytes } from "#crypto/utils.ts";
import { once } from "#fp";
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
import { readFileOrNull } from "#shared/read-file.ts";
import { listBunnyDir } from "#shared/storage/bunny-listing.ts";
import {
  isStorageEnabled,
  type ResolvedStorage,
  resolveStorage,
  runWithStorageConfig,
  setStorageConfigForTest,
} from "#shared/storage/config.ts";
import { streamChunks } from "#shared/stream-chunks.ts";
import { countExternalSubrequest } from "#shared/subrequest-budget.ts";
import { getDeleteOverride } from "#shared/test-overrides.ts";

export { isStorageEnabled, runWithStorageConfig, setStorageConfigForTest };

const EXT_TO_MIME = Object.fromEntries(
  IMAGE_MIMES.map((mime) => [IMAGE_FORMATS[mime].extension, mime]),
) as Record<string, ImageMime>;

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

/** Write raw or encrypted bytes to local storage and create parent folders. */
const localWrite = async (
  dir: string,
  data: Uint8Array,
  filename: string,
): Promise<void> => {
  const path = `${dir}/${filename}`;
  await Deno.mkdir(path.slice(0, path.lastIndexOf("/")), { recursive: true });
  await Deno.writeFile(path, data);
};

type BunnyStorage = Extract<ResolvedStorage, { kind: "bunny" }>;

const requireStorage = (): Exclude<ResolvedStorage, { kind: "none" }> => {
  const storage = resolveStorage();
  if (storage.kind === "none") {
    throw new Error(
      "Storage is not configured. Set STORAGE_ZONE_NAME and STORAGE_ZONE_KEY for Bunny CDN, or LOCAL_STORAGE_PATH for local storage.",
    );
  }
  return storage;
};

const dispatchStorage = async <T>(
  local: (dir: string) => Promise<T>,
  bunny: (storage: BunnyStorage) => Promise<T>,
): Promise<T> => {
  const storage = requireStorage();
  return storage.kind === "local"
    ? await local(storage.path)
    : await bunny(storage);
};

/** Lazily load the Bunny storage SDK on first Bunny operation. */
const loadStorageSdk = once(() => import("#shared/bunny-storage-sdk.ts"));

type StorageSdk = Awaited<ReturnType<typeof loadStorageSdk>>;
type StorageZoneHandle = ReturnType<
  StorageSdk["zone"]["connect_with_accesskey"]
>;

/** Connect to Bunny storage, count one subrequest, and run one file action. */
const withBunnyFile = async <T>(
  storage: BunnyStorage,
  label: string,
  filename: string,
  run: (
    file: StorageSdk["file"],
    sz: StorageZoneHandle,
    path: string,
  ) => Promise<T>,
): Promise<T> => {
  const sdk = await loadStorageSdk();
  const sz = sdk.zone.connect_with_accesskey(
    sdk.regions.StorageRegion.Falkenstein,
    storage.zoneName,
    storage.zoneKey,
  );
  countExternalSubrequest(label);
  return await run(sdk.file, sz, `/${filename}`);
};

/** Upload raw bytes to storage, routing to local or Bunny based on config */
export const uploadRaw = (
  data: Uint8Array,
  filename: string,
): Promise<string> =>
  dispatchStorage(
    async (dir) => {
      await localWrite(dir, data, filename);
      return filename;
    },
    async (storage) => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(data);
          controller.close();
        },
      });
      await withBunnyFile(
        storage,
        "storage upload",
        filename,
        (file, sz, path) =>
          file.upload(sz, path, stream as never, {
            contentType: "application/octet-stream",
          }),
      );
      return filename;
    },
  );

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
export const downloadRaw = (filename: string): Promise<Uint8Array | null> =>
  dispatchStorage(
    (dir) => readFileOrNull(`${dir}/${filename}`),
    async (storage) => {
      try {
        const { stream } = await withBunnyFile(
          storage,
          "storage download",
          filename,
          (file, sz, path) => file.download(sz, path),
        );
        return collectStream(stream as ReadableStream<Uint8Array>);
      } catch (err) {
        if (isFileNotFound(err as Error)) return null;
        throw err;
      }
    },
  );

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
  await dispatchStorage(
    (dir) => Deno.remove(`${dir}/${filename}`),
    async (storage) => {
      await withBunnyFile(
        storage,
        "storage delete",
        filename,
        (file, sz, path) => file.remove(sz, path),
      );
    },
  );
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
export const listFilesWithMeta = (
  prefix: string,
): Promise<StorageFileMeta[]> => {
  const { dir, namePrefix } = splitListingPrefix(prefix);
  return dispatchStorage(
    async (root) => {
      const base = `${root}/${dir}`;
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
    },
    async (storage) => {
      const items = await listBunnyDir(
        storage.zoneName,
        storage.zoneKey,
        dir,
        prefix,
      );
      return sortByName(
        items
          // Bunny lists directories alongside files. Keep only files so per-site
          // backup folders do not appear as entries (local storage filters isFile).
          .filter((item) => !item.IsDirectory)
          .map((item) => ({
            name: String(item.ObjectName || ""),
            size: Number(item.Length) || 0,
          }))
          .filter((f) => f.name !== "" && f.name.startsWith(namePrefix))
          .map((f) => ({ name: `${dir}${f.name}`, size: f.size })),
      );
    },
  );
};

/** List files in storage matching a prefix (names only), sorted by name. */
export const listFiles = async (prefix: string): Promise<string[]> =>
  (await listFilesWithMeta(prefix)).map((f) => f.name);
