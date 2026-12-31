/**
 * Listing file uploads and deletions.
 *
 * Handles the attachment field on the create and edit forms (validate, replace
 * the old file, upload, persist) plus standalone attachment removal.
 * First-class images link from the image admin and item Images tabs.
 */

import { logActivity } from "#db/activity-log.ts";
import { updateListing } from "#db/listings/records.ts";
import { listingWithCountHandler } from "#features/admin/listing-entity.ts";
import { redirect } from "#features/http/response.ts";
import { formGuardAt } from "#features/http/route-gates.ts";
import type { TypedRouteHandler } from "#features/http/router.ts";
import { compact } from "#fp";
import { t } from "#i18n";
import { entityReturnPath } from "#shared/admin/pages.ts";
import { ErrorCode, logDebug, logError } from "#shared/logger/index.ts";
import { tryDeleteFile } from "#shared/storage/cleanup.ts";
import {
  ATTACHMENT_ERROR_MESSAGES,
  deleteFile,
  generateAttachmentFilename,
  isStorageEnabled,
  uploadAttachment,
  validateAttachment,
} from "#shared/storage/index.ts";

/** Upload a multipart attachment for a listing, or say why it was rejected. */
const processFormAttachment = async (
  formData: FormData,
  listingId: number,
  existingAttachmentUrl?: string,
): Promise<string | null> => {
  if (!isStorageEnabled()) return null;
  const entry = formData.get("attachment");
  if (!(entry instanceof File) || entry.size === 0) {
    if (entry !== null && !(entry instanceof File)) {
      logDebug(
        "Storage",
        `Attachment field "attachment" is ${typeof entry}, not File`,
      );
    }
    return null;
  }

  const data = new Uint8Array(await entry.arrayBuffer());
  const checked = validateAttachment(data);
  if (!checked.valid) return ATTACHMENT_ERROR_MESSAGES[checked.error];

  if (existingAttachmentUrl) {
    await tryDeleteFile(
      existingAttachmentUrl,
      listingId,
      "old Attachment cleanup",
    );
  }

  const filename = generateAttachmentFilename(entry.name);
  const [uploadResult] = await Promise.allSettled([
    uploadAttachment(data, filename),
  ]);
  if (uploadResult.status === "fulfilled") {
    await updateListing(listingId, {
      attachmentName: entry.name,
      attachmentUrl: filename,
    });
    await logActivity("Attachment uploaded for listing", listingId);
    return null;
  }
  const detail = `Attachment upload failed: ${String(uploadResult.reason)}`;
  logError({
    code: ErrorCode.STORAGE_UPLOAD,
    detail,
    listingId,
  });
  return detail;
};

/** Process attachment upload and redirect, reporting any upload errors.
 *
 * `warning`, when set, is a non-fatal caveat to surface even when the create
 * succeeded, for example a duplicate unable to carry its required-child gate.
 * The redirect becomes a warning flash, not a plain success, carrying the
 * caveat. The operator is never told an unqualified "success" for a partial
 * outcome. Upload errors still take precedence and are appended too. */
export const processUploadsAndRedirect = async (
  formData: FormData,
  listingId: number,
  redirectUrl: string,
  successMessage: string,
  existingAttachmentUrl?: string,
  warning?: string | null,
): Promise<Response> => {
  const attachmentError = await processFormAttachment(
    formData,
    listingId,
    existingAttachmentUrl,
  );
  const caveats = compact([warning, attachmentError]);
  if (caveats.length > 0) {
    return redirect(
      redirectUrl,
      t("listings_table.uploaded_with_caveats", {
        caveats: caveats.join("; "),
        success: successMessage,
      }),
      false,
    );
  }
  return redirect(redirectUrl, successMessage, true);
};

/** Handle POST /admin/listing/:id/attachment/delete. */
export const handleAttachmentDelete: TypedRouteHandler<"POST /admin/listing/:id/attachment/delete"> =
  listingWithCountHandler(formGuardAt("/admin/listing/:id/attachment/delete"))(
    async (listing, _session, _form, _request, { id }) => {
      const returnPath = entityReturnPath("/admin/listings", id);
      if (!isStorageEnabled()) {
        return redirect(returnPath, t("images.storage_off"), false);
      }
      const url = listing.attachmentUrl;
      if (url) {
        const [deleteResult] = await Promise.allSettled([deleteFile(url)]);
        if (deleteResult.status !== "fulfilled") {
          const detail = `Attachment removal failed: ${String(deleteResult.reason)}`;
          logError({
            code: ErrorCode.STORAGE_DELETE,
            detail,
            listingId: listing.id,
          });
          return redirect(
            returnPath,
            t("listings_table.file_removal_failed", { label: "Attachment" }),
            false,
          );
        }
        await updateListing(id, { attachmentName: "", attachmentUrl: "" });
        await logActivity(`Attachment removed for '${listing.name}'`, listing);
      }
      return redirect(
        returnPath,
        t("listings_table.file_removed", { label: "Attachment" }),
        true,
      );
    },
  );
