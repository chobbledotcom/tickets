/**
 * Admin header image settings routes - upload and delete the public-site
 * header image. Owner-only access enforced via settingsPageRoute / OWNER_MULTIPART.
 */

import { logActivity } from "#db/activity-log.ts";
import { settings } from "#db/settings.ts";
import { t } from "#i18n";
import { settingsPageRoute } from "#routes/admin/settings/helpers.ts";
import { OWNER_MULTIPART, withAuth } from "#routes/auth.ts";
import { errorRedirect } from "#routes/response.ts";
import { ImageDecodeError } from "#shared/images/formats.ts";
import { FULL_IMAGE_TARGET } from "#shared/images/targets.ts";
import { ErrorCode, logError } from "#shared/logger.ts";
import { fail, ok } from "#shared/response.ts";
import { tryResultAsync } from "#shared/result.ts";
import { settingsPagePath } from "#shared/settings/pages.ts";
import {
  deleteFile,
  IMAGE_ERROR_MESSAGES,
  isStorageEnabled,
  uploadImageTargets,
  validateImage,
} from "#shared/storage.ts";
import { tryDeleteFile } from "#shared/storage-cleanup.ts";

const APPEARANCE_PATH = settingsPagePath("appearance");

/** Run a storage mutation for the header image and redirect with a flash. */
const applyHeaderImageChange = async <T>(
  run: () => Promise<T>,
  opts: {
    activity: string;
    errorCode: (typeof ErrorCode)[keyof typeof ErrorCode];
    failLogPrefix: string;
    failMessage: string;
    formId: string;
    nextUrl: (value: T) => string;
    okMessage: string;
  },
): Promise<Response> => {
  const previous = settings.headerImageUrl;
  const result = await tryResultAsync(run);
  if (result.ok) {
    const next = opts.nextUrl(result.value);
    await settings.update.headerImageUrl(next);
    if (previous && next) {
      await tryDeleteFile(previous, undefined, `header image: ${previous}`);
    }
    await logActivity(opts.activity);
    return ok(APPEARANCE_PATH, opts.okMessage, { formId: opts.formId });
  }
  if (result.error instanceof ImageDecodeError) {
    return fail(APPEARANCE_PATH, IMAGE_ERROR_MESSAGES.invalid_content, {
      formId: opts.formId,
      status: 422,
    });
  }
  logError({
    code: opts.errorCode,
    detail: `${opts.failLogPrefix}: ${String(result.error)}`,
  });
  return fail(APPEARANCE_PATH, opts.failMessage, {
    formId: opts.formId,
    status: 502,
  });
};

/** Handle POST /admin/settings/header-image - owner only (multipart) */
export const handleHeaderImagePost = (request: Request): Promise<Response> =>
  withAuth(request, OWNER_MULTIPART, async (_session, formData) => {
    if (!isStorageEnabled()) {
      return errorRedirect(
        APPEARANCE_PATH,
        t("error.image_storage_not_configured"),
        undefined,
        503,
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
        validation.error === "too_large" ? 413 : 422,
      );
    }

    return applyHeaderImageChange(
      () =>
        uploadImageTargets(data, validation.detectedType, [FULL_IMAGE_TARGET]),
      {
        activity: "Header image uploaded",
        errorCode: ErrorCode.STORAGE_UPLOAD,
        failLogPrefix: "Header image upload failed",
        failMessage: t("success.header_image_upload_failed"),
        formId: "settings-header-image",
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
        404,
      );
    }

    return applyHeaderImageChange(() => deleteFile(settings.headerImageUrl), {
      activity: "Header image removed",
      errorCode: ErrorCode.STORAGE_DELETE,
      failLogPrefix: "Header image removal failed",
      failMessage: t("success.header_image_removal_failed"),
      formId: "settings-header-image-delete",
      nextUrl: () => "",
      okMessage: t("success.header_image_removed"),
    });
  },
);
