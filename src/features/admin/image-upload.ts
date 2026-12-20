/**
 * Shared first-class image form handling. The record module owns the upload,
 * the record insert, and the metadata rule. This module adapts a multipart
 * form to them.
 */

import { t } from "#i18n";
import { formDataToParams } from "#routes/csrf.ts";
import { notFoundResponse, redirect } from "#routes/response.ts";
import type { CreateImageBodySchema } from "#shared/admin-api-images.ts";
import type { FormParams } from "#shared/form-data.ts";
import type { ItemLinkTarget } from "#shared/item-links/target.ts";
import {
  type ImageFile,
  type ImageMetadata,
  imageMetadata,
  uploadAndCreateImage,
} from "#shared/records/images.ts";
import type { ResponseHandler } from "#shared/response-steps.ts";
import type { ApiBody } from "#shared/rest/api-body-fields.ts";
import type { WriteResult } from "#shared/rest/crud-api-types.ts";
import {
  errorResult,
  type Failure,
  okResult,
  type Result,
} from "#shared/result.ts";
import type { Image } from "#types";

export const imageMetadataFromForm = (
  form: FormParams,
): Result<ImageMetadata> =>
  imageMetadata(form.getString("name"), form.getString("altText"));

const base64Bytes = (text: string): Result<Uint8Array> => {
  try {
    return okResult(Uint8Array.fromBase64(text));
  } catch {
    return errorResult("file must be base64 text");
  }
};

/** Storage errors can contain private details. Keep them out of JSON. */
export const apiUploadFailure = (failure: Failure & { status?: number }) =>
  failure.status === 502
    ? { ...errorResult("Image upload failed"), status: 502 }
    : failure;

export const imageUploadFromJson = (
  body: ApiBody<typeof CreateImageBodySchema>,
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
): Promise<WriteResult<Image>> => {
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
  return redirect(failurePath, result.error, false, {
    status: result.status ?? 422,
  });
};
/* jscpd:ignore-end */
