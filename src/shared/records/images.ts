/**
 * The image record: its table, its one write rule, its upload boundary, its
 * Site-content authorization, and its storage-backed delete. Both the admin
 * pages and the JSON API run their writes through this one module.
 */

import {
  resultRows,
  type TxScope,
  useTransaction,
  withTransaction,
} from "#db/client.ts";
import { imageTargetExistsOn } from "#db/image-selection.ts";
import {
  appendImageToItem,
  deleteImageRecord,
  getAllImages,
  getImageUsesForImageOn,
  type ImageInput,
  insertImageRecord,
  setItemsForImage,
  updateImageRecord,
} from "#db/images.ts";
import {
  missingItemLinkTargets,
  missingItemLinkTargetsMessage,
} from "#db/item-link-targets.ts";
import { records } from "#db/record-table.ts";
import { tables } from "#db/select/tables.ts";
import { refuseTheWriteOn } from "#db/transaction.ts";
import { t } from "#i18n";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { ImageDecodeError } from "#shared/images/formats.ts";
import {
  byNameThenUpload,
  type ImageAccessBlock,
  imageAccessBlock,
  itemLinkKindRefusal,
} from "#shared/images/library.ts";
import {
  FULL_IMAGE_TARGET,
  THUMB_IMAGE_TARGET,
} from "#shared/images/targets.ts";
import {
  type ItemLinkTarget,
  isWarehouseItemLinkType,
  itemLinkTargets,
} from "#shared/item-links/target.ts";
import { ErrorCode, logError } from "#shared/logger.ts";
import { sortByName } from "#shared/name-order.ts";
import { IMAGE_FIELDS } from "#shared/records/image-fields.ts";
import type { WriteResult } from "#shared/rest/crud-api-types.ts";
import { fieldsTooLongErrorOrNull } from "#shared/rest/field-caps.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import {
  type DeleteVerdict,
  logNameActivity,
  type RecordActor,
  type RecordShapeOf,
} from "#shared/rest/record.ts";
import {
  removeRowOrRefuse,
  resultWrites,
} from "#shared/rest/record-command.ts";
import { transactionValidationMessageOrRethrow } from "#shared/rest/write-error.ts";
import {
  errorResult,
  okResult,
  type Result,
  tryResultAsync,
} from "#shared/result.ts";
import {
  IMAGE_ERROR_MESSAGES,
  isStorageEnabled,
  uploadImageTargets,
  validateImage,
} from "#shared/storage.ts";
import {
  deleteImageStorageFilesStrict,
  tryDeleteFile,
} from "#shared/storage-cleanup.ts";
import {
  type NonEmptyString,
  nonEmptyString,
} from "#shared/validation/string.ts";
import type { Image } from "#types";

const logImage = logNameActivity("Image");

/** The name and alt text one image record carries. */
export type ImageMetadata = Pick<ImageInput, "name" | "altText">;

/** The file bytes a new image is made from, and the type its uploader
 *  declared. */
export type ImageFile = {
  bytes: Uint8Array;
  contentType: string;
};

/** The name and alt text a write carries, checked by the rules both surfaces
 *  share. A name is required. The rendered inputs' length caps hold for a
 *  crafted request too. */
export const imageMetadata = (
  submittedName: string,
  submittedAltText: string,
): Result<ImageMetadata> => {
  const name = submittedName.trim();
  if (name === "") return errorResult(t("images.error.name_required"));
  const metadata = { altText: submittedAltText.trim(), name };
  const tooLong = fieldsTooLongErrorOrNull(IMAGE_FIELDS, metadata);
  return tooLong === null ? okResult(metadata) : errorResult(tooLong);
};

/** Store one file pair and answer the names it wrote. */
export const uploadImageFiles = async (
  file: ImageFile,
): Promise<
  WriteResult<{ filename: NonEmptyString; filenameThumb: NonEmptyString }>
> => {
  if (!isStorageEnabled()) {
    return { ...errorResult(t("images.storage_off")), status: 503 };
  }
  const validation = validateImage(file.bytes, file.contentType);
  if (!validation.valid) {
    const failure = errorResult(IMAGE_ERROR_MESSAGES[validation.error]);
    return validation.error === "too_large"
      ? { ...failure, status: 413 }
      : failure;
  }
  const uploaded = await tryResultAsync(() =>
    uploadImageTargets(file.bytes, validation.detectedType, [
      FULL_IMAGE_TARGET,
      THUMB_IMAGE_TARGET,
    ]),
  );
  if (!uploaded.ok) {
    if (uploaded.error instanceof ImageDecodeError) {
      return {
        ...errorResult(IMAGE_ERROR_MESSAGES.invalid_content),
        status: 422,
      };
    }
    logError({
      code: ErrorCode.STORAGE_UPLOAD,
      detail: "Image upload failed",
      error: uploaded.error,
    });
    return { ...errorResult(t("images.error.upload_failed")), status: 502 };
  }
  const [filename, filenameThumb] = uploaded.value;
  return okResult({
    filename: nonEmptyString(filename as string, "image filename"),
    filenameThumb: nonEmptyString(
      filenameThumb as string,
      "image thumbnail filename",
    ),
  });
};

const cleanUnrecordedUpload = async (input: ImageInput): Promise<void> => {
  await tryDeleteFile(input.filename, undefined, "failed image record cleanup");
  await tryDeleteFile(
    input.filenameThumb,
    undefined,
    "failed image thumbnail record cleanup",
  );
};

/** Insert the row and its first use, or remove the unrecorded upload. */
const insertUploadedImage = async (
  input: ImageInput,
  target?: ItemLinkTarget,
): Promise<Result<Image>> => {
  const stored = await withTransaction(async (tx) => {
    if (target !== undefined && !(await imageTargetExistsOn(tx, target))) {
      return errorResult("notFound");
    }
    const row = await insertImageRecord(input, tx);
    if (target !== undefined) await appendImageToItem(row.id, target, tx);
    return okResult(row);
  }).catch(async (error) => {
    await cleanUnrecordedUpload(input);
    throw error;
  });
  if (!stored.ok) await cleanUnrecordedUpload(input);
  return stored;
};

/** Upload one image's files, insert its library row, and log the upload. */
export const uploadAndCreateImage = async (
  metadata: ImageMetadata,
  file: ImageFile,
  target?: ItemLinkTarget,
): Promise<WriteResult<Image>> => {
  const filenames = await uploadImageFiles(file);
  if (!filenames.ok) return filenames;
  const stored = await insertUploadedImage(
    { ...metadata, ...filenames.value },
    target,
  );
  if (stored.ok) await logImage(stored.value.name, "uploaded");
  return stored;
};

/** What one image write carries: the stored metadata and the links an update
 *  replaces. A null link list keeps the stored links. The list is absent on
 *  create. The page's boxes can name a record deleted after the page loaded,
 *  so the page sets `skipMissingItems`. The API refuses such a link. */
export type ImageWriteInput = ImageInput & {
  items?: ItemLinkTarget[] | null;
  preserveHiddenWarehouseLinks?: boolean;
  skipMissingItems?: true;
};

/** The one image rule: the name and alt text both doors answer with. */
const imageRule = (input: ImageWriteInput): Result<ImageWriteInput> => {
  const metadata = imageMetadata(input.name, input.altText ?? "");
  if (!metadata.ok) return metadata;
  return okResult({
    ...input,
    ...metadata.value,
  });
};

/** Log and block a manager from changing or deleting a Site-content image. */
const IMAGE_ACCESS_KEYS: Record<ImageAccessBlock, ImageRefusal> = {
  site_content: "images.news_gated",
  warehouse: "images.warehouse_gated",
};

const IMAGE_REFUSALS = {
  "images.delete.pending": 409,
  "images.delete.storage_failed": 502,
  "images.news_gated": 403,
  "images.news_target_gated": 403,
  "images.storage_off": 503,
  "images.warehouse_gated": 403,
  "images.warehouse_target_gated": 403,
} as const;

type ImageRefusal = keyof typeof IMAGE_REFUSALS;

const imageRefusalStatus = (error: string): number | undefined =>
  Object.hasOwn(IMAGE_REFUSALS, error)
    ? IMAGE_REFUSALS[error as ImageRefusal]
    : undefined;

const imageRefusalMessage = (error: string): string =>
  imageRefusalStatus(error) === undefined ? error : t(error);

type AuthorisedImageWork<Value, Failure extends string> = (
  image: Image,
) => Promise<Result<Value, Failure>>;

const withAuthorisedImageOn = async <Value, Failure extends string>(
  tx: TxScope,
  id: number,
  actor: RecordActor | undefined,
  run: AuthorisedImageWork<Value, Failure>,
): Promise<Result<Value, "notFound" | ImageRefusal | Failure>> => {
  const [image] = resultRows(
    await tx.execute(records.images.byId(id).everyColumn()),
  );
  if (image === undefined) return errorResult("notFound");
  if (actor !== undefined) {
    const block = await imageAccessBlock(
      actor.session.adminLevel,
      image.id,
      tx,
    );
    if (block !== null) {
      await logImage(image.name, "denied", tx);
      return errorResult(IMAGE_ACCESS_KEYS[block]);
    }
  }
  return run(image);
};

const targetRefusalKey = (
  adminLevel: RecordActor["session"]["adminLevel"] | undefined,
  items: readonly ItemLinkTarget[] | null | undefined,
): ImageRefusal | null => {
  if (adminLevel === undefined) return null;
  for (const item of items ?? []) {
    const refusal = itemLinkKindRefusal(adminLevel, item.kind);
    if (refusal !== null) return refusal;
  }
  return null;
};

const imageChangeRefusal = (
  image: Image,
  input: ImageWriteInput,
  actor?: RecordActor,
): ImageRefusal | null =>
  image.deletePending
    ? "images.delete.pending"
    : targetRefusalKey(actor?.session.adminLevel, input.items);

/** The row write and its links commit together. A link that names no stored
 *  record refuses the whole write, so the image keeps its links. With
 *  `skipMissingItems`, that link does not land and the rest of the write
 *  goes on. */
const updateInTransaction = (
  tx: TxScope,
  id: number,
  input: ImageWriteInput,
  actor: RecordActor | undefined,
): Promise<Result<Image, string>> =>
  withAuthorisedImageOn(tx, id, actor, async (stored) => {
    const refusal = imageChangeRefusal(stored, input, actor);
    if (refusal !== null) return errorResult(refusal);
    const missing = input.skipMissingItems
      ? []
      : await missingItemLinkTargets(tx, input.items ?? []);
    refuseTheWriteOn(
      missing.length === 0 ? null : missingItemLinkTargetsMessage(missing),
    );
    const row = await updateImageRecord(
      id,
      { altText: input.altText, name: input.name },
      tx,
    );
    if (input.items) {
      const preserved = input.preserveHiddenWarehouseLinks
        ? (await getImageUsesForImageOn(tx, id))
            .filter((use) => isWarehouseItemLinkType(use.itemType))
            .map((use) => itemLinkTargets.of(use.itemType)(use.itemId))
        : [];
      await setItemsForImage(id, [...input.items, ...preserved], tx);
    }
    return okResult(row);
  });

/** Update one image and its links. A link conflict answers its own message
 *  as the error. */
const updateImage = (
  id: number,
  input: ImageWriteInput,
  transaction?: TxScope,
  actor?: RecordActor,
): Promise<Result<Image, string>> =>
  useTransaction(transaction, (tx) =>
    updateInTransaction(tx, id, input, actor),
  ).catch((error) => errorResult(transactionValidationMessageOrRethrow(error)));

const claimImageDeletion = (id: number, actor: RecordActor | undefined) =>
  withTransaction((tx) =>
    withAuthorisedImageOn(tx, id, actor, async (stored) => {
      if (!isStorageEnabled())
        return errorResult("images.storage_off" as const);
      if (!stored.deletePending) {
        await updateImageRecord(id, { deletePending: true }, tx);
      }
      return okResult(stored);
    }),
  );

/** Keep the image unavailable until a retry removes both files. */
const destroyImage = async (
  image: Image,
  _input: unknown,
  actor?: RecordActor,
): Promise<Result<void, ImageRefusal | "notFound">> => {
  const claim = await claimImageDeletion(image.id, actor);
  if (!claim.ok) return claim;
  try {
    await deleteImageStorageFilesStrict(claim.value);
  } catch {
    return errorResult("images.delete.storage_failed");
  }
  return (await deleteImageRecord(image.id))
    ? okResult(undefined)
    : errorResult("notFound");
};

export const imageRecord = defineNamedRowRecord<
  RecordShapeOf<Image, ImageWriteInput>
>()({
  api: ADMIN_API_RESOURCES.images,
  fields: IMAGE_FIELDS,
  getAll: async () => sortByName(await getAllImages(), byNameThenUpload),
  load: records.images.find,
  nameLabel: "images.delete.confirm_label",
  rule: imageRule,
  surface: { deleteDestination: "imageDelete", list: "images" },
  table: tables.images,
  write: resultWrites<Image, ImageWriteInput, string, DeleteVerdict>({
    create: (input) => insertUploadedImage(input),
    createVerb: "uploaded",
    message: imageRefusalMessage,
    notFound: "notFound",
    remove: removeRowOrRefuse<Image, ImageRefusal | "notFound">({
      destroy: destroyImage,
      message: imageRefusalMessage,
      notFound: "notFound",
      status: imageRefusalStatus,
    }),
    status: imageRefusalStatus,
    transaction: "own",
    update: updateImage,
  }),
});
