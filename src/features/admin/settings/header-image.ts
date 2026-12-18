/**
 * Admin header image settings routes - upload and delete the public-site
 * header image.
 */

import { logActivity } from "#db/activity-log.ts";
import { settings } from "#db/settings.ts";
import { t } from "#i18n";
import {
  settingsEndpointOk,
  settingsPost,
} from "#routes/admin/settings/helpers.ts";
import { gatedPost, multipartPolicyFor } from "#routes/auth.ts";
import { errorRedirect } from "#routes/response.ts";
import { adminDestinationAt } from "#shared/admin-surface.ts";
import { FULL_IMAGE_TARGET } from "#shared/images/targets.ts";
import { ErrorCode, logError } from "#shared/logger.ts";
import {
  settingsEndpointPath,
  settingsEndpointReturnPath,
  settingsFormId,
} from "#shared/settings/endpoints.ts";
import {
  deleteFile,
  IMAGE_ERROR_MESSAGES,
  isStorageEnabled,
  uploadImageTargets,
  validateImage,
} from "#shared/storage.ts";
import { tryDeleteFile } from "#shared/storage-cleanup.ts";

type HeaderEndpoint = "headerImage" | "headerImageDelete";

const headerError = (
  message: string,
  endpoint: HeaderEndpoint = "headerImage",
) =>
  errorRedirect(
    settingsEndpointReturnPath(endpoint),
    message,
    settingsFormId(endpoint),
  );

/** Run a storage mutation for the header image and redirect with a flash. */
const applyHeaderImageChange = async <T>(
  run: () => Promise<T>,
  opts: {
    activity: string;
    errorCode: (typeof ErrorCode)[keyof typeof ErrorCode];
    failLogPrefix: string;
    failMessage: string;
    endpoint: HeaderEndpoint;
    nextUrl: (value: T) => string;
    okMessage: string;
  },
): Promise<Response> => {
  const [result] = await Promise.allSettled([run()]);
  if (result.status === "fulfilled") {
    await settings.update.headerImageUrl(opts.nextUrl(result.value));
    await logActivity(opts.activity);
    // After delete, `#settings-header-image-delete` is no longer rendered on
    // the page, so both upload and removal land on the upload form anchor.
    return settingsEndpointOk("headerImage", opts.okMessage);
  }
  logError({
    code: opts.errorCode,
    detail: `${opts.failLogPrefix}: ${String(result.reason)}`,
  });
  return headerError(opts.failMessage, opts.endpoint);
};

const headerUpload = adminDestinationAt(settingsEndpointPath("headerImage"));

const withHeaderStorage =
  <Args extends unknown[]>(run: (...args: Args) => Promise<Response>) =>
  (...args: Args): Promise<Response> =>
    isStorageEnabled()
      ? run(...args)
      : Promise.resolve(headerError(t("error.image_storage_not_configured")));

/** Handle POST /admin/settings/header-image - owner only (multipart) */
export const handleHeaderImagePost = gatedPost(
  multipartPolicyFor(headerUpload),
)(
  withHeaderStorage(async (_session, formData) => {
    const entry = formData.get("headerImage");
    if (!(entry instanceof File) || entry.size === 0) {
      return headerError(t("error.no_image_provided"));
    }

    const data = new Uint8Array(await entry.arrayBuffer());
    const validation = validateImage(data, entry.type);
    if (!validation.valid) {
      return headerError(IMAGE_ERROR_MESSAGES[validation.error]);
    }

    // Delete the old header image when one exists (best-effort: a failure
    // here does not block the new upload)
    const existingUrl = settings.headerImageUrl;
    if (existingUrl) {
      await tryDeleteFile(
        existingUrl,
        undefined,
        `header image: ${existingUrl}`,
      );
    }

    return applyHeaderImageChange(
      () =>
        uploadImageTargets(data, validation.detectedType, [FULL_IMAGE_TARGET]),
      {
        activity: "Header image uploaded",
        endpoint: "headerImage",
        errorCode: ErrorCode.STORAGE_UPLOAD,
        failLogPrefix: "Header image upload failed",
        failMessage: t("success.header_image_upload_failed"),
        nextUrl: (urls) => urls[0] as string,
        okMessage: t("success.header_image_uploaded"),
      },
    );
  }),
);

/** Handle POST /admin/settings/header-image/delete - owner only */
export const handleHeaderImageDeletePost = settingsPost({
  endpoint: "headerImageDelete",
})(
  withHeaderStorage(async () => {
    if (!settings.headerImageUrl) {
      return headerError(t("error.no_header_image"));
    }

    return applyHeaderImageChange(() => deleteFile(settings.headerImageUrl), {
      activity: "Header image removed",
      endpoint: "headerImageDelete",
      errorCode: ErrorCode.STORAGE_DELETE,
      failLogPrefix: "Header image removal failed",
      failMessage: t("success.header_image_removal_failed"),
      nextUrl: () => "",
      okMessage: t("success.header_image_removed"),
    });
  }),
);
