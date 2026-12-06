/**
 * The image record: its table, its one write rule, its upload boundary, its
 * Site-content authorization, and its storage-backed delete. Both the admin
 * pages and the JSON API run their writes through this one module.
 */

import { type TxScope, withTransaction } from "#db/client.ts";
import {
  deleteImageRecord,
  getAllImages,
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
import { withinCaps } from "#shared/forms/text-cap.ts";
import {
  byNameThenUpload,
  siteContentBlocksManager,
} from "#shared/images/library.ts";
import {
  FULL_IMAGE_TARGET,
  THUMB_IMAGE_TARGET,
} from "#shared/images/targets.ts";
import {
  type ItemLinkTarget,
  isSiteContentItemLinkType,
} from "#shared/item-links/target.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { ErrorCode, logError } from "#shared/logger.ts";
import { sortByName } from "#shared/name-order.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import {
  type DeleteVerdict,
  logNameActivity,
  type RecordActor,
  type RecordShapeOf,
  type Refused,
} from "#shared/rest/record.ts";
import {
  removeRowOrRefuse,
  resultWrites,
} from "#shared/rest/record-command.ts";
import { transactionValidationMessageOrRethrow } from "#shared/rest/write-error.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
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
import { type Image, isSiteRole } from "#types";

const logImage = logNameActivity("Image");

/** The name and alt text one image record carries. */
export type ImageMetadata = {
  name: string;
  altText: string;
};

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
  const altText = submittedAltText.trim();
  // The rendered inputs cap length in the browser, but a crafted POST skips
  // the browser, so the parser carries the same limit for both fields.
  return withinCaps(
    [
      { label: t("images.field.name"), max: MAX_INPUT_LENGTH, text: name },
      {
        label: t("images.field.alt_text"),
        max: MAX_INPUT_LENGTH,
        text: altText,
      },
    ],
    { altText, name },
  );
};

/** Store one file pair and answer the names it wrote. */
export const uploadImageFiles = async (
  file: ImageFile,
): Promise<
  Result<{ filename: NonEmptyString; filenameThumb: NonEmptyString }>
> => {
  if (!isStorageEnabled()) {
    return errorResult(t("images.storage_off"));
  }
  const validation = validateImage(file.bytes, file.contentType);
  if (!validation.valid) {
    return errorResult(IMAGE_ERROR_MESSAGES[validation.error]);
  }
  try {
    const [filename, filenameThumb] = await uploadImageTargets(
      file.bytes,
      validation.detectedType,
      [FULL_IMAGE_TARGET, THUMB_IMAGE_TARGET],
    );
    return okResult({
      filename: nonEmptyString(filename as string, "image filename"),
      filenameThumb: nonEmptyString(
        filenameThumb as string,
        "image thumbnail filename",
      ),
    });
  } catch (err) {
    const detail = `Image upload failed: ${String(err)}`;
    logError({ code: ErrorCode.STORAGE_UPLOAD, detail });
    return errorResult(detail);
  }
};

/** Insert one image whose files are already uploaded. A failed insert removes
 *  the files it names, so no upload is left without a library entry. */
const insertUploadedImage = async (input: ImageInput): Promise<Image> => {
  try {
    return await insertImageRecord(input);
  } catch (err) {
    await tryDeleteFile(
      input.filename,
      undefined,
      "failed image record cleanup",
    );
    await tryDeleteFile(
      input.filenameThumb,
      undefined,
      "failed image thumbnail record cleanup",
    );
    throw err;
  }
};

/** Upload one image's files, insert its library row, and log the upload. */
export const uploadAndCreateImage = async (
  metadata: ImageMetadata,
  file: ImageFile,
): Promise<Result<Image>> => {
  const filenames = await uploadImageFiles(file);
  if (!filenames.ok) return filenames;
  const row = await insertUploadedImage({ ...metadata, ...filenames.value });
  await logImage(row.name, "uploaded");
  return okResult(row);
};

/** What one image write carries: the stored metadata and the links an update
 *  replaces. A null link list keeps the stored links. The list is absent on
 *  create. The page's boxes can name a record deleted after the page loaded,
 *  so the page sets `skipMissingItems`. The API refuses such a link. */
export type ImageWriteInput = ImageInput & {
  items?: ItemLinkTarget[] | null;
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
const deniedBySiteContent = async (
  image: Image,
  actor: RecordActor | undefined,
): Promise<boolean> => {
  if (
    actor === undefined ||
    !(await siteContentBlocksManager(actor.session.adminLevel, image.id))
  ) {
    return false;
  }
  await logImage(image.name, "denied");
  return true;
};

const hasSiteContentLink = (
  items: readonly ItemLinkTarget[] | null | undefined,
): boolean =>
  (items ?? []).some((item) => isSiteContentItemLinkType(item.kind));

/** Block managers from editing Site-content images or adding Site links. */
const authorizeImageUpdate = async (
  stored: Image,
  input: ImageWriteInput,
  actor: RecordActor | undefined,
): Promise<Refused | null> => {
  if (await deniedBySiteContent(stored, actor)) {
    return { kind: "refused", message: t("images.news_gated"), status: 403 };
  }
  if (
    actor !== undefined &&
    !isSiteRole(actor.session.adminLevel) &&
    hasSiteContentLink(input.items)
  ) {
    return {
      kind: "refused",
      message: t("images.news_target_gated"),
      status: 403,
    };
  }
  return null;
};

/** The row write and its links commit together. A link that names no stored
 *  record refuses the whole write, so the image keeps its links. With
 *  `skipMissingItems`, that link does not land and the rest of the write
 *  goes on. */
const updateInTransaction = async (
  tx: TxScope,
  id: number,
  input: ImageWriteInput,
): Promise<Result<Image, "notFound">> => {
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
  if (row === null) return errorResult("notFound");
  if (input.items !== null && input.items !== undefined) {
    await setItemsForImage(id, input.items, tx);
  }
  return okResult(row);
};

/** Update one image and its links. A link conflict answers its own message
 *  as the error. */
const updateImage = (
  id: number,
  input: ImageWriteInput,
): Promise<Result<Image, string>> =>
  withTransaction((tx) => updateInTransaction(tx, id, input)).catch((error) =>
    errorResult(transactionValidationMessageOrRethrow(error)),
  );

type ImageRemoveError = "site_content" | "storage_failed" | "storage_off";

const IMAGE_REMOVE_ERRORS: Record<
  ImageRemoveError,
  { key: string; status: number }
> = {
  site_content: { key: "images.news_gated", status: 403 },
  storage_failed: { key: "images.delete.storage_failed", status: 500 },
  storage_off: { key: "images.storage_off", status: 400 },
};

/** Delete the stored files first, then remove the database record. Keeping the
 *  row when storage fails lets the operator retry instead of orphaning files. */
const destroyImage = async (
  image: Image,
  _input: unknown,
  actor?: RecordActor,
): Promise<Result<void, ImageRemoveError>> => {
  if (await deniedBySiteContent(image, actor)) {
    return errorResult("site_content");
  }
  if (!isStorageEnabled()) return errorResult("storage_off");
  try {
    await deleteImageStorageFilesStrict(image);
  } catch {
    return errorResult("storage_failed");
  }
  await deleteImageRecord(image.id);
  return okResult(undefined);
};

export const imageRecord = defineNamedRowRecord<
  RecordShapeOf<Image, ImageWriteInput>
>()({
  api: ADMIN_API_RESOURCES.images,
  getAll: async () => sortByName(await getAllImages(), byNameThenUpload),
  load: records.images.find,
  nameLabel: "images.delete.confirm_label",
  rule: imageRule,
  surface: { deleteDestination: "imageDelete", list: "images" },
  table: tables.images,
  write: resultWrites<Image, ImageWriteInput, string, DeleteVerdict>({
    authorizeUpdate: authorizeImageUpdate,
    create: async (input) => okResult(await insertUploadedImage(input)),
    createVerb: "uploaded",
    message: (conflict) => conflict,
    notFound: "notFound",
    remove: removeRowOrRefuse<Image, ImageRemoveError>({
      destroy: destroyImage,
      message: (error) => t(IMAGE_REMOVE_ERRORS[error].key),
      status: (error) => IMAGE_REMOVE_ERRORS[error].status,
    }),
    transaction: "own",
    update: updateImage,
  }),
});
