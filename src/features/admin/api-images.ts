/**
 * Admin JSON API routes for the image library. The audience, write rules,
 * Site-content authorization, and storage-backed delete all come from the
 * image record. This module translates the wire bodies and hydrates each row's
 * links and proxy URLs.
 */

import { getImageUsesForImages } from "#db/images.ts";
import { wireItemRefs } from "#shared/admin-api-item-links.ts";
import type { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { getImageProxyUrl } from "#shared/image-proxy-url.ts";
import { itemLinkTargets } from "#shared/item-links/target.ts";
import {
  type ImageWriteInput,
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
import { okResult } from "#shared/result.ts";
import { isStorageEnabled } from "#shared/storage/config.ts";
import type { Image, ImageUse } from "#types";
import { apiUploadFailure, imageUploadFromJson } from "./image-upload.ts";

type ImageEntry = typeof ADMIN_API_RESOURCES.images;

/** The row's hydrated fields: the links and the two proxy URLs. */
const imageExtras = (image: Image, uses: readonly ImageUse[]) => ({
  items: wireItemRefs(
    uses,
    (use) => use.itemId,
    (use) => use.itemType,
  ),
  thumb_url: image.deletePending ? "" : getImageProxyUrl(image.filenameThumb),
  url: image.deletePending ? "" : getImageProxyUrl(image.filename),
});

const hydrateImages = (rows: readonly Image[]): Promise<HydratedRows> =>
  hydrateById(rows, getImageUsesForImages, (row, uses) =>
    imageExtras(row, uses ?? []),
  );

/** The upload and the record one create body names. The files go up at the
 *  door because the wire carries bytes, not a form. The record then inserts
 *  the row and logs it. */
const toCreateInput: WriteMapper<
  ImageWriteInput,
  WriteBody<ImageEntry["createBodySchema"]>,
  null
> = async (body) => {
  const upload = imageUploadFromJson(body);
  if (!upload.ok) return upload;
  const filenames = await uploadImageFiles(upload.value.file);
  if (!filenames.ok) return apiUploadFailure(filenames);
  return okResult({ ...upload.value.metadata, ...filenames.value });
};

/** One update's metadata and links. An absent field keeps the stored value,
 *  and an absent `items` leaves the stored links alone (null). */
const toUpdateInput: WriteMapper<
  ImageWriteInput,
  WriteBody<ImageEntry["updateBodySchema"]>,
  Image
> = (body, existing) =>
  okResult({
    altText: (body.alt_text ?? existing.altText).trim(),
    filename: existing.filename,
    filenameThumb: existing.filenameThumb,
    items:
      body.items === undefined
        ? null
        : body.items.map(({ item_id: itemId, item_type: itemType }) =>
            itemLinkTargets.of(itemType)(itemId),
          ),
    name: (body.name ?? existing.name).trim(),
  });

export const imageApiRoutes = recordApi(imageRecord, {
  hydrate: hydrateImages,
  listExtras: () => ({ storage_enabled: isStorageEnabled() }),
  stripKeys: ["filename", "filename_thumb"],
  toCreateInput,
  toUpdateInput,
});
