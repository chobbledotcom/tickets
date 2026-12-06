/**
 * Admin JSON API routes for the image library. The audience, write rules,
 * Site-content authorization, and storage-backed delete all come from the
 * image record. This module translates the wire bodies and hydrates each row's
 * links and proxy URLs.
 */

import {
  getImageUsesForImageOnPrimary,
  getImageUsesForImages,
} from "#db/images.ts";
import { wireItemRefs } from "#shared/admin-api-item-links.ts";
import type { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { getImageProxyUrl } from "#shared/image-proxy-url.ts";
import { itemLinkTargets } from "#shared/item-links/target.ts";
import {
  type ImageWriteInput,
  imageMetadata,
  imageRecord,
  uploadImageFiles,
} from "#shared/records/images.ts";
import type {
  HydratedRows,
  WriteBody,
  WriteMapper,
} from "#shared/rest/crud-api-types.ts";
import { hydrateById } from "#shared/rest/hydrate.ts";
import { recordApi } from "#shared/rest/record-api.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { isStorageEnabled } from "#shared/storage/config.ts";
import type { Image, ImageUse } from "#types";

type ImageEntry = typeof ADMIN_API_RESOURCES.images;

/** The row's hydrated fields: the links and the two proxy URLs. */
const imageExtras = (image: Image, uses: readonly ImageUse[]) => ({
  items: wireItemRefs(
    uses,
    (use) => use.itemId,
    (use) => use.itemType,
  ),
  thumb_url: getImageProxyUrl(image.filenameThumb),
  url: getImageProxyUrl(image.filename),
});

const hydrateImages = (rows: readonly Image[]): Promise<HydratedRows> =>
  hydrateById(rows, getImageUsesForImages, (row, uses) =>
    imageExtras(row, uses ?? []),
  );

/** The rows a write answered, hydrated from the primary: a write's answer must
 *  show the links it just stored, not a lagging replica's. */
const hydrateImageAfterWrite = async (rows: Image[]): Promise<HydratedRows> => {
  const extras = await Promise.all(
    rows.map(async (row) => {
      const uses = await getImageUsesForImageOnPrimary(row.id);
      return [row.id, imageExtras(row, uses)] as const;
    }),
  );
  return new Map(extras);
};

/** The bytes a base64 body names. A value that is not base64 text is a bad
 *  request, so the decoder's throw becomes a refusal here. */
const base64Bytes = (text: string): Result<Uint8Array> => {
  try {
    return okResult(Uint8Array.fromBase64(text));
  } catch {
    return errorResult("file must be base64 text");
  }
};

/** The upload and the record one create body names. The files go up at the
 *  door because the wire carries bytes, not a form. The record then inserts
 *  the row and logs it. */
const toCreateInput: WriteMapper<
  ImageWriteInput,
  WriteBody<ImageEntry["createBodySchema"]>,
  null
> = async (body) => {
  const metadata = imageMetadata(body.name, body.alt_text ?? "");
  if (!metadata.ok) return metadata;
  const bytes = base64Bytes(body.file);
  if (!bytes.ok) return bytes;
  const filenames = await uploadImageFiles({
    bytes: bytes.value,
    contentType: body.content_type,
  });
  if (!filenames.ok) return filenames;
  return okResult({ ...metadata.value, ...filenames.value });
};

/** One update's metadata and links. An absent field keeps the stored value,
 *  and an absent `items` leaves the stored links alone (null). */
const toUpdateInput: WriteMapper<
  ImageWriteInput,
  WriteBody<ImageEntry["updateBodySchema"]>,
  Image
> = (body, existing) =>
  okResult({
    altText: body.alt_text ?? existing.altText,
    filename: existing.filename,
    filenameThumb: existing.filenameThumb,
    items:
      body.items === undefined
        ? null
        : body.items.map(({ item_id: itemId, item_type: itemType }) =>
            itemLinkTargets.of(itemType)(itemId),
          ),
    name: body.name ?? existing.name,
  });

export const imageApiRoutes = recordApi(imageRecord, {
  hydrate: hydrateImages,
  hydrateAfterWrite: hydrateImageAfterWrite,
  listExtras: () => ({ storage_enabled: isStorageEnabled() }),
  stripKeys: ["filename", "filename_thumb"],
  toCreateInput,
  toUpdateInput,
});
