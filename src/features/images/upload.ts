/**
 * Shared first-class image form handling. The record module owns the upload,
 * the record insert, and the metadata rule. This module adapts a multipart
 * form to them.
 */

import { formDataToParams } from "#features/http/csrf.ts";
import { notFoundResponse, redirect } from "#features/http/response.ts";
import { t } from "#i18n";
import type { FormParams } from "#shared/forms/data.ts";
import type { ItemLinkTarget } from "#shared/item-links/target.ts";
import { apiFaultText, paramFault } from "#shared/param-faults.ts";
import type { ResponseHandler } from "#shared/response/steps.ts";
import type { WriteBody } from "#shared/rest/crud-api-types.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { Image } from "#types";
import type { CreateImageBodySchema } from "./api-schema.ts";
import {
  type ImageFile,
  type ImageMetadata,
  imageMetadata,
  uploadAndCreateImage,
} from "./record.ts";

export const imageMetadataFromForm = (
  form: FormParams,
): Result<ImageMetadata> =>
  imageMetadata(form.getString("name"), form.getString("altText"));

const base64Bytes = (text: string): Result<Uint8Array> => {
  try {
    return okResult(Uint8Array.fromBase64(text));
  } catch {
    return errorResult(
      apiFaultText(paramFault("file", "file", "must be base64 text")),
    );
  }
};

export const imageUploadFromJson = (
  body: WriteBody<typeof CreateImageBodySchema>,
): Result<{ metadata: ImageMetadata; file: ImageFile }> => {
  const metadata = imageMetadata(body.name, body.alt_text ?? "");
  if (!metadata.ok) return metadata;
  const bytes = base64Bytes(body.file);
  if (!bytes.ok) return bytes;
  return okResult({
    file: { bytes: bytes.value, contentType: body.content_type },
    metadata: metadata.value,
  });
};

const imageFileFromForm = (formData: FormData): Result<File> => {
  const entry = formData.get("image");
  return entry instanceof File && entry.size > 0
    ? okResult(entry)
    : errorResult(t("images.error.file_required"));
};

export const createImageFromUpload = async (
  formData: FormData,
  target?: ItemLinkTarget,
): Promise<Result<Image>> => {
  const metadata = imageMetadataFromForm(formDataToParams(formData));
  if (!metadata.ok) return metadata;
  const file = imageFileFromForm(formData);
  if (!file.ok) return file;
  return uploadAndCreateImage(
    metadata.value,
    {
      bytes: new Uint8Array(await file.value.arrayBuffer()),
      contentType: file.value.type,
    },
    target,
  );
};

/* jscpd:ignore-start -- small result-branch delegation coincidence */
export const withUploadedImage = async (
  formData: FormData,
  failurePath: string,
  useImage: ResponseHandler<[value: Image]>,
  target?: ItemLinkTarget,
): Promise<Response> => {
  const result = await createImageFromUpload(formData, target);
  if (result.ok) return useImage(result.value);
  if (result.error === "notFound") return notFoundResponse();
  return redirect(failurePath, result.error, false);
};
/* jscpd:ignore-end */
