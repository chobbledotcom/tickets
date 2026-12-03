/**
 * Admin JSON API routes for the image library. The audience and the write
 * path come from the image record. This module translates the wire body: a
 * base64 create and an item-link update. It also preserves the manager
 * refusals that depend on the actor.
 *
 * The create carries the picture itself as base64 text, because the admin API
 * has one body mode. The record's upload boundary stores the files and writes
 * the row.
 */

import {
  getImageUsesForImageOnPrimary,
  getImageUsesForImages,
} from "#db/images.ts";
import { t } from "#i18n";
import { verifyIdentifierOrJsonError } from "#routes/admin/confirmation.ts";
import { apiErrorResponse } from "#routes/api/cors.ts";
import type { AuthPolicy } from "#routes/auth.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn } from "#routes/router.ts";
import { UpdateImageBodySchema } from "#shared/admin-api-images.ts";
import { wireItemRefs } from "#shared/admin-api-item-links.ts";
import {
  ADMIN_API_RESOURCES,
  adminApiIdParam,
} from "#shared/admin-api-resources.ts";
import { getImageProxyUrl } from "#shared/image-proxy-url.ts";
import { whenSiteContentBlocksManager } from "#shared/images/library.ts";
import {
  type ItemLinkTarget,
  type ItemLinkType,
  isSiteContentItemLinkType,
  itemLinkTargets,
} from "#shared/item-links/target.ts";
import {
  type ImageMetadata,
  type ImageWriteInput,
  imageMetadataOrError,
  imageRecord,
  uploadImageFiles,
} from "#shared/records/images.ts";
import type {
  HydratedRows,
  WriteBody,
  WriteMapper,
} from "#shared/rest/crud-api-types.ts";
import {
  answerParsed,
  parseApiBody,
  withApiEntity,
} from "#shared/rest/crud-parsers.ts";
import { hydrateById } from "#shared/rest/hydrate.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";
import {
  recordApi,
  recordJsonDeletePolicy,
  recordJsonPolicy,
} from "#shared/rest/record-api.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { isStorageEnabled } from "#shared/storage.ts";
import { deleteImageStorageFilesStrict } from "#shared/storage-cleanup.ts";
import {
  type AdminLevel,
  type AdminSession,
  type Image,
  type ImageUse,
  isSiteRole,
} from "#types";

const ENTRY = ADMIN_API_RESOURCES.images;
const ID_PARAM = adminApiIdParam(ENTRY.label);

type ImageEntry = typeof ADMIN_API_RESOURCES.images;

/** The links a row carries, as every image endpoint answers with them. */
const imageItems = (uses: readonly ImageUse[]) =>
  wireItemRefs(
    uses,
    (use) => use.itemId,
    (use) => use.itemType,
  );

/** The two proxy URLs a row carries. */
const imageUrls = (image: Image) => ({
  thumb_url: getImageProxyUrl(image.filenameThumb),
  url: getImageProxyUrl(image.filename),
});

/** The row an image endpoint answers with. */
type ImageResponseRow = (
  image: Image,
  uses: readonly ImageUse[],
) => Record<string, unknown>;

/** One image as every image endpoint answers with it. */
const toImageRow: ImageResponseRow = (image, uses) => ({
  alt_text: image.altText,
  id: image.id,
  items: imageItems(uses),
  name: image.name,
  ...imageUrls(image),
});

/** The row's hydrated fields: the links and the two proxy URLs. */
const imageExtras: ImageResponseRow = (image, uses) => ({
  items: imageItems(uses),
  ...imageUrls(image),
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

// ─── Body mapping ──────────────────────────────────────────────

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
  const metadata = imageMetadataOrError(body.name, body.alt_text ?? "");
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

/** The input an update maps: its metadata is always complete, because the
 *  metadata check fills the alt text it read. */
type ImageUpdateInput = ImageWriteInput & { altText: string };

/** One update's metadata and links. An absent field keeps the stored value,
 *  and an absent `items` leaves the stored links alone (null). */
const toUpdateInput: WriteMapper<
  ImageUpdateInput,
  WriteBody<ImageEntry["updateBodySchema"]>,
  Image
> = (body, existing) => {
  const metadata = imageMetadataOrError(
    body.name ?? existing.name,
    body.alt_text ?? existing.altText,
  );
  if (!metadata.ok) return metadata;
  return okResult({
    ...metadata.value,
    filename: existing.filename,
    filenameThumb: existing.filenameThumb,
    items:
      body.items === undefined
        ? null
        : body.items.map(({ item_id: itemId, item_type: itemType }) =>
            itemLinkTargets.of(itemType)(itemId),
          ),
  });
};

// ─── Manager refusals ──────────────────────────────────────────

/** A manager cannot change or remove an image that a news post or a page
 *  shows. Its name, its alt text, and its presence all render there. */
const siteContentRefusal = async (
  adminLevel: AdminLevel,
  imageId: number,
): Promise<Response | null> =>
  whenSiteContentBlocksManager(
    adminLevel,
    imageId,
    apiErrorResponse(t("images.news_gated"), 403),
  );

/** A manager never links an image to a news post or a page, because those
 *  surfaces belong to the Site roles. */
const submittedLinkRefusal = (
  items: readonly { item_type: ItemLinkType }[] | undefined,
  adminLevel: AdminLevel,
): Response | null =>
  items !== undefined &&
  !isSiteRole(adminLevel) &&
  items.some(({ item_type: itemType }) => isSiteContentItemLinkType(itemType))
    ? apiErrorResponse(t("images.news_target_gated"), 403)
    : null;

// ─── Handlers ──────────────────────────────────────────────────

/** The update page's audience, and the roles its JSON route admits. */
const updatePolicy = recordJsonPolicy(imageRecord);

/** The delete page's destination gives the delete route its audience. */
const deletePolicy = recordJsonDeletePolicy(imageRecord);

/** The shared gate for one image write: load the row, then refuse a Site
 *  content image to a role that cannot edit the Site surfaces. */
const withImageWrite =
  (
    handler: (
      image: Image,
      session: AdminSession,
      body: Record<string, unknown>,
    ) => Promise<Response>,
    policy: AuthPolicy<"json">,
  ): RouteHandlerFn =>
  (request, params) =>
    withApiEntity(
      request,
      (id, session) => imageRecord.load(id, { session }),
      params[ID_PARAM] as number,
      ENTRY.label,
      async (image, session, body) => {
        const blocked = await siteContentRefusal(session.adminLevel, image.id);
        return blocked ?? handler(image, session, body);
      },
      policy,
    );

const handleUpdate: RouteHandlerFn = withImageWrite(
  async (existing, session, body) =>
    answerParsed(
      parseApiBody(UpdateImageBodySchema, body),
      async (parsedValue) => {
        const input = await toUpdateInput(parsedValue, existing);
        if (!input.ok) return apiErrorResponse(input.error);
        const linkRefusal = submittedLinkRefusal(
          parsedValue.items,
          session.adminLevel,
        );
        if (linkRefusal !== null) return linkRefusal;
        const outcome = await writeImageUpdate(existing, {
          items: input.value.items ?? null,
          metadata: {
            altText: input.value.altText,
            name: input.value.name,
          },
        });
        if ("refusal" in outcome) return outcome.refusal;
        return jsonResponse({
          image: toImageRow(
            outcome.row,
            await getImageUsesForImageOnPrimary(outcome.row.id),
          ),
        });
      },
    ),
  updatePolicy,
);

const handleDelete: RouteHandlerFn = withImageWrite(
  async (image, _session, body) => {
    const mismatch = verifyIdentifierOrJsonError(
      image.name,
      body.confirm_identifier,
      `${ENTRY.label} name`,
    );
    if (mismatch) return apiErrorResponse(mismatch);
    if (!isStorageEnabled()) {
      return apiErrorResponse(t("images.storage_off"));
    }
    // The files go first. A failed storage delete keeps the record, so the
    // caller can retry instead of leaving files no library entry names.
    try {
      await deleteImageStorageFilesStrict(image);
    } catch {
      return apiErrorResponse(t("images.delete.storage_failed"), 500);
    }
    const verdict = await imageRecord.remove(image.id);
    if (verdict.kind === "deleted") return jsonResponse({ status: "ok" });
    return apiErrorResponse(`${ENTRY.label} not found`, 404);
  },
  deletePolicy,
);

/** What the update transaction module answers the page's direct callers:
 *  the row it wrote, or the response that refuses it. */
type ImageUpdate = {
  items: ItemLinkTarget[] | null;
  metadata: ImageMetadata;
};

type UpdateOutcome = { refusal: Response } | { row: Image };

export const writeImageUpdate = async (
  image: Image,
  input: ImageUpdate,
): Promise<UpdateOutcome> => {
  const verdict = await imageRecord.update(image.id, {
    ...input.metadata,
    filename: image.filename,
    filenameThumb: image.filenameThumb,
    items: input.items,
  });
  if (verdict.kind === "refused") {
    return { refusal: apiErrorResponse(verdict.message) };
  }
  if (verdict.kind === "not-found") {
    return { refusal: apiErrorResponse(`${ENTRY.label} not found`, 404) };
  }
  return { row: verdict.row };
};

export const imageApiRoutes: Record<string, RouteHandlerFn> = recordApi<
  typeof ADMIN_API_RESOURCES.images,
  RecordShapeOf<Image, ImageWriteInput>
>(imageRecord, {
  hydrate: hydrateImages,
  hydrateAfterWrite: hydrateImageAfterWrite,
  listExtras: () => ({ storage_enabled: isStorageEnabled() }),
  overrides: { delete: handleDelete, update: handleUpdate },
  stripKeys: ["filename", "filename_thumb"],
  toCreateInput,
  toUpdateInput,
});
