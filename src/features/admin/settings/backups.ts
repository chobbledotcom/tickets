/** Admin backup routes. Restores run out of band through `deno task restore`. */

import { getEncryptionKeyString } from "#crypto/encryption.ts";
import {
  backupBudget,
  createAndUploadBackup,
  PostUploadPruneError,
} from "#db/backup.ts";
import {
  backupDir,
  backupTimestamp,
  isBackupLeaf,
  isBackupPath,
  isRemoteDatabase,
  parseBackupTime,
} from "#db/backup-storage.ts";
import { t } from "#i18n";
import { createActionHandler } from "#routes/admin/actions.ts";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import { pageGuardFor } from "#routes/auth.ts";
import {
  downloadResponse,
  errorRedirect,
  htmlResponse,
  warningRedirect,
} from "#routes/response.ts";
import { authPageAt } from "#routes/route-gates.ts";
import type { TypedRouteHandler } from "#routes/router.ts";
import { adminDestinationAt, adminPattern } from "#shared/admin-surface.ts";
import { formatDatetimeLabel } from "#shared/dates.ts";
import { formatBytes } from "#shared/format-units.ts";
import { MAX_BACKUPS } from "#shared/limits.ts";
import { ErrorCode, logError } from "#shared/logger.ts";
import { requireValue } from "#shared/required-value.ts";
import { getStorageBackend } from "#shared/storage/config.ts";
import {
  downloadRaw,
  getBasename,
  listFilesWithMeta,
  type StorageFileMeta,
} from "#shared/storage.ts";
import {
  adminBackupPage,
  type BackupEntry,
  type BackupPageState,
} from "#templates/admin/settings/backups.tsx";

const parseBackupEntry = (file: StorageFileMeta): BackupEntry => {
  const takenAt = new Date(
    requireValue(parseBackupTime(file.name), "Backup path has a timestamp"),
  );
  return {
    filename: getBasename(file.name),
    label: formatDatetimeLabel(takenAt.toISOString()),
    sizeLabel: formatBytes(file.size),
    timestamp: backupTimestamp(takenAt),
  };
};

/** Pick this database's backups out of a folder listing, newest first. */
const toBackupEntries = (files: StorageFileMeta[]): BackupEntry[] =>
  files
    .filter((file) => isBackupPath(file.name))
    .toReversed()
    .map(parseBackupEntry);

/** Read folder metadata, or report the raw error and return null on failure. */
const loadBackupFilesOrNull = async (): Promise<StorageFileMeta[] | null> => {
  try {
    return await listFilesWithMeta(backupDir());
  } catch (error) {
    // Keep the original error (with URL and folder path) for Sentry while the
    // page renders a plain message with no internal paths.
    logError({ code: ErrorCode.STORAGE_LIST, detail: "backup listing", error });
    return null;
  }
};

const getBackupPageState = async (): Promise<BackupPageState> => {
  const storageBackend = getStorageBackend();
  const base = {
    encryptionKey: getEncryptionKeyString(),
    isRemote: isRemoteDatabase(),
    listingFailed: false,
    maxBackups: MAX_BACKUPS,
    storageBackend,
  };
  if (storageBackend === "none") {
    return { ...base, backups: [], createBlocked: null };
  }

  const budget = await backupBudget();
  const createBlocked = budget.fits
    ? null
    : { available: budget.available, needed: budget.needed };
  const files = await loadBackupFilesOrNull();
  return files === null
    ? { ...base, backups: [], createBlocked, listingFailed: true }
    : { ...base, backups: toBackupEntries(files), createBlocked };
};

const handleBackupGet: TypedRouteHandler<"GET /admin/backup"> = authPageAt(
  "/admin/backup",
)(async (session, _request, flash) =>
  adminBackupPage(
    session,
    await getBackupPageState(),
    flash.error,
    flash.success,
  ),
);

const handleBackupCreate: TypedRouteHandler<"POST /admin/backup/create"> =
  createActionHandler({
    execute: async () => {
      if (getStorageBackend() === "none") {
        return errorRedirect(
          adminPattern("backup"),
          t("backup.storage_not_configured"),
          undefined,
          503,
        );
      }
      // Refuse up front when the dump cannot fit the request's subrequest
      // allowance, instead of crashing partway through the table reads.
      const budget = await backupBudget();
      if (!budget.fits) {
        return errorRedirect(
          adminPattern("backup"),
          t("backup.create_too_large_error"),
          undefined,
          409,
        );
      }
      return createAndUploadBackup();
    },
    message: "Database backup created",
    onError: (error) => {
      if (error instanceof PostUploadPruneError) {
        logError({
          code: ErrorCode.STORAGE_LIST,
          detail: "backup prune",
          error,
        });
        return warningRedirect(
          adminPattern("backup"),
          t("backup.prune_warning"),
        );
      }
      logError({ code: ErrorCode.STORAGE_UPLOAD, detail: "backup", error });
      return errorRedirect(
        adminPattern("backup"),
        t("backup.create_error"),
        undefined,
        502,
      );
    },
    pattern: "/admin/backup/create",
    successRedirect: adminPattern("backup"),
  });

const handleBackupDownload: TypedRouteHandler<
  "GET /admin/backup/download/:filename"
> = (request, { filename }) =>
  pageGuardFor(adminDestinationAt("/admin/backup/download/:filename"))(
    request,
    async () => {
      if (!isBackupLeaf(filename)) {
        return htmlResponse("Invalid backup filename", 400);
      }

      const data = await downloadRaw(`${backupDir()}${filename}`);
      if (!data) return htmlResponse("Backup file not found", 404);

      const body = data.buffer.slice(
        data.byteOffset,
        data.byteOffset + data.byteLength,
      ) as ArrayBuffer;
      return downloadResponse(body, filename, "application/zip");
    },
  );

export const adminHandlers = defineAdminRoutes({
  "GET /admin/backup": handleBackupGet,
  "GET /admin/backup/download/:filename": handleBackupDownload,
  "POST /admin/backup/create": handleBackupCreate,
});
