/**
 * Admin header image settings routes - upload and delete the public-site
 * header image. Owner-only access enforced via settingsPageRoute / OWNER_MULTIPART.
 */

import { logActivity } from "#db/activity-log.ts";
import { settings } from "#db/settings.ts";
import { OWNER_MULTIPART, withAuth } from "#features/auth.ts";
import { errorRedirect } from "#features/response.ts";
import { t } from "#i18n";
import { FULL_IMAGE_TARGET } from "#shared/images/targets.ts";
import { ErrorCode, logError } from "#shared/logger.ts";
import { fail } from "#shared/response.ts";
import { settingsFormId } from "#shared/settings/endpoints.ts";
import { settingsPagePath } from "#shared/settings/pages.ts";
import {
  deleteFile,
  IMAGE_ERROR_MESSAGES,
  isStorageEnabled,
  uploadImageTargets,
  validateImage,
} from "#shared/storage.ts";
import { tryDeleteFile } from "#shared/storage-cleanup.ts";
import { settingsEndpointOk, settingsPageRoute } from "./helpers.ts";

const APPEARANCE_PATH = settingsPagePath("appearance");

/** Run a storage mutation for the header image and redirect with a flash. */
const applyHeaderImageChange = async <T>(
  run: () => Promise<T>,
  opts: {
    activity: string;
    endpoint: "headerImage" | "headerImageDelete";
    errorCode: (typeof ErrorCode)[keyof typeof ErrorCode];
    failLogPrefix: string;
    failMessage: string;
    nextUrl: (value: T) => string;
    okMessage: string;
  },
): Promise<Response> => {
  const [result] = await Promise.allSettled([run()]);
  if (result.status === "fulfilled") {
    await settings.update.headerImageUrl(opts.nextUrl(result.value));
    await logActivity(opts.activity);
    return settingsEndpointOk(opts.endpoint, opts.okMessage);
  }
  logError({
    code: opts.errorCode,
    detail: `${opts.failLogPrefix}: ${String(result.reason)}`,
  });
  return fail(APPEARANCE_PATH, opts.failMessage, {
    formId: settingsFormId(opts.endpoint),
  });
};

/** Handle POST /admin/settings/header-image - owner only (multipart) */
export const handleHeaderImagePost = (request: Request): Promise<Response> =>
  withAuth(request, OWNER_MULTIPART, async (_session, formData) => {
    if (!isStorageEnabled()) {
      return errorRedirect(
        APPEARANCE_PATH,
        t("error.image_storage_not_configured"),
        "settings-header-image",
      );
    }

    const entry = formData.get("headerImage");
    if (!(entry instanceof File) || entry.size === 0) {
      return errorRedirect(
        APPEARANCE_PATH,
        t("error.no_image_provided"),
        "settings-header-image",
      );
    }

    const data = new Uint8Array(await entry.arrayBuffer());
    const validation = validateImage(data, entry.type);
    if (!validation.valid) {
      return errorRedirect(
        APPEARANCE_PATH,
        IMAGE_ERROR_MESSAGES[validation.error],
        "settings-header-image",
      );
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
  });

/** Handle POST /admin/settings/header-image/delete - owner only */
export const handleHeaderImageDeletePost = settingsPageRoute("appearance")(
  async (_form, _errorPage) => {
    if (!settings.headerImageUrl) {
      return errorRedirect(
        APPEARANCE_PATH,
        t("error.no_header_image"),
        "settings-header-image",
      );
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
  },
);
