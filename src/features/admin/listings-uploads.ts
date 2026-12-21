/**
 * Listing file uploads and deletions.
 *
 * Handles the attachment field on the create and edit forms and standalone
 * attachment removal.
 * First-class images link from the image admin and item Images tabs.
 */

import { logActivity } from "#db/activity-log.ts";
import { switchListingAttachment } from "#db/listings/records.ts";
import { compact } from "#fp";
import { t } from "#i18n";
import { redirect, warningRedirect } from "#routes/response.ts";
import { formGuardAt } from "#routes/route-gates.ts";
import type { TypedRouteHandler } from "#routes/router.ts";
import { entityReturnPath } from "#shared/admin-pages.ts";
import { ErrorCode, logDebug, logError } from "#shared/logger.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import {
  ATTACHMENT_ERROR_MESSAGES,
  deleteFile,
  generateAttachmentFilename,
  isStorageEnabled,
  uploadAttachment,
  validateAttachment,
} from "#shared/storage.ts";
import { tryDeleteFile } from "#shared/storage-cleanup.ts";
import { listingWithCountHandler } from "./listing-entity.ts";

/** Check the file size before the listing write or a copy of the file bytes. */
export const readListingAttachment = (
  formData: FormData,
): Result<File | null> => {
  const entry = formData.get("attachment");
  if (!(entry instanceof File) || entry.size === 0) {
    if (entry !== null && !(entry instanceof File)) {
      logDebug(
        "Storage",
        `Attachment field "attachment" is ${typeof entry}, not File`,
      );
    }
    return okResult(null);
  }
  const checked = validateAttachment(entry.size);
  return checked.valid
    ? okResult(entry)
    : errorResult(ATTACHMENT_ERROR_MESSAGES[checked.error]);
};

const processFormAttachment = async (
  entry: File,
  listingId: number,
  existingAttachmentUrl = "",
): Promise<string | null> => {
  if (!isStorageEnabled()) return t("images.storage_off");
  const data = new Uint8Array(await entry.arrayBuffer());

  const filename = generateAttachmentFilename(entry.name);
  try {
    await uploadAttachment(data, filename);
  } catch (error) {
    logError({
      code: ErrorCode.STORAGE_UPLOAD,
      detail: "Attachment upload failed",
      error,
      listingId,
    });
    return t("listings_table.attachment_upload_failed");
  }
  const linked = await switchListingAttachment(
    listingId,
    existingAttachmentUrl,
    {
      attachmentName: entry.name,
      attachmentUrl: filename,
    },
  );
  if (!linked) {
    await tryDeleteFile(filename, listingId, "Unlinked attachment cleanup");
    return t("listings_table.attachment_changed");
  }
  if (existingAttachmentUrl) {
    await tryDeleteFile(
      existingAttachmentUrl,
      listingId,
      "old Attachment cleanup",
    );
  }
  await logActivity("Attachment uploaded for listing", listingId);
  return null;
};

/** The save already succeeded. Show any upload or child link error on the
 *  saved listing, not on a form that can create a second copy. */
export const processUploadsAndRedirect = async (
  attachment: File | null,
  listingId: number,
  redirectUrl: string,
  successMessage: string,
  existingAttachmentUrl?: string,
  warning?: string | null,
): Promise<Response> => {
  const uploadWarning = attachment
    ? await processFormAttachment(attachment, listingId, existingAttachmentUrl)
    : null;
  if (!warning && !uploadWarning) {
    return redirect(redirectUrl, successMessage, true);
  }
  return warningRedirect(
    entityReturnPath("/admin/listings", listingId),
    t("listings_table.uploaded_with_caveats", {
      caveats: compact([warning, uploadWarning]).join(" "),
      success: successMessage,
    }),
  );
};

/** Handle POST /admin/listing/:id/attachment/delete. */
export const handleAttachmentDelete: TypedRouteHandler<"POST /admin/listing/:id/attachment/delete"> =
  listingWithCountHandler(formGuardAt("/admin/listing/:id/attachment/delete"))(
    async (listing, _session, _form, _request, { id }) => {
      const returnPath = entityReturnPath("/admin/listings", id);
      const url = listing.attachmentUrl;
      if (url) {
        if (!isStorageEnabled()) {
          return redirect(returnPath, t("images.storage_off"), false, {
            status: 503,
          });
        }
        try {
          await deleteFile(url);
        } catch (error) {
          logError({
            code: ErrorCode.STORAGE_DELETE,
            detail: "Attachment removal failed",
            error,
            listingId: listing.id,
          });
          return redirect(
            returnPath,
            t("listings_table.file_removal_failed", { label: "Attachment" }),
            false,
            { status: 502 },
          );
        }
        const cleared = await switchListingAttachment(id, url, {
          attachmentName: "",
          attachmentUrl: "",
        });
        if (!cleared) {
          return redirect(
            returnPath,
            t("listings_table.attachment_changed"),
            false,
            {
              status: 409,
            },
          );
        }
        await logActivity(`Attachment removed for '${listing.name}'`, listing);
      }
      return redirect(
        returnPath,
        t("listings_table.file_removed", { label: "Attachment" }),
        true,
      );
    },
  );
