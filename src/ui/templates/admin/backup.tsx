// effects: pure
/**
 * Admin backup/restore page template
 */

import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { requireValue } from "#shared/required-value.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { dataPageRenderer } from "#templates/admin/admin-page-spec.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { ProseSection } from "#templates/components/prose-section.tsx";
import { renderTable } from "#templates/components/table.tsx";

export type BackupEntry = {
  filename: string;
  /** Friendly, timezone-aware datetime label, for example
   *  "Monday 15 January 2024 at 12:30 UTC" */
  label: string;
  sizeLabel: string;
  /** Raw UTC timestamp exactly as it appears in the backup's filename,
   *  for example "2024-01-15T12-30-00-000Z" — the backup's unambiguous identifier. */
  timestamp: string;
};

export type BackupPageState = {
  /** Storage folder this database's backups live in, for example "my-site/". */
  backupFolder: string;
  backups: BackupEntry[];
  /** Set when the dump cannot fit one request's subrequest allowance —
   *  the create button is replaced with an explanation.
   *
   *  @unread-fields dynamic-read: t('backup.create_too_large', state.createBlocked)
   *  interpolates available and needed by ICU placeholder name. */
  createBlocked: { available: number; needed: number } | null;
  encryptionKey: string;
  isRemote: boolean;
  /** Why the stored-backup listing failed, or null when it succeeded. */
  listingError: string | null;
  /** Maximum backups retained before the oldest is purged */
  maxBackups: number;
  storageEnabled: boolean;
  /** Bunny storage zone the backups are read from. Null on local storage. */
  storageZone: string | null;
};

/* jscpd:ignore-start -- declarative table column definitions, not code */
const backupsTable = defineTable<BackupEntry>([
  {
    cell: (backup) => backup.label,
    header: () => t("common.created"),
  },
  {
    cell: (backup) => <code>{backup.timestamp}</code>,
    header: () => t("backup.table_timestamp"),
  },
  {
    cell: (backup) => backup.sizeLabel,
    header: () => t("backup.table_size"),
  },
  {
    cell: (backup) => (
      <a href={`/admin/backup/download/${backup.filename}`}>
        {t("backup.download_link")}
      </a>
    ),
    class: "actions",
    header: () => t("common.actions"),
  },
]);
/* jscpd:ignore-end */

/** Summary note: how many backups exist and when the oldest will be purged. */
const RetentionNote = ({
  backups,
  maxBackups,
}: {
  backups: BackupEntry[];
  maxBackups: number;
}): JSX.Element => {
  const count = backups.length;
  const remaining = maxBackups - count;
  const oldest = requireValue(
    backups.at(-1),
    "Retention note requires at least one backup",
  ).label;
  return (
    <div class="prose">
      <p>
        {t("backup.retention_count", { count })}
        {t("backup.retention_kept", { maxBackups })}
        {remaining > 0
          ? t("backup.retention_remaining", { remaining })
          : t("backup.retention_purge", { oldest })}
      </p>
    </div>
  );
};

const renderBody = (state: BackupPageState): JSX.Element => (
  <>
    {!state.isRemote && (
      <p>
        <em>{t("backup.local_database_warning")}</em>
      </p>
    )}

    {!state.storageEnabled && (
      <p>
        <em>{t("backup.storage_not_configured")}</em>
      </p>
    )}

    <ProseSection
      bare
      footer={
        <pre>
          <code>{state.encryptionKey}</code>
        </pre>
      }
      title={t("backup.encryption_key_heading")}
    >
      <p>{t("backup.encryption_key_description")}</p>
    </ProseSection>

    {state.storageEnabled && (
      <>
        <ProseSection
          bare
          footer={
            !state.createBlocked && (
              <AdminSaveForm
                action="/admin/backup/create"
                class="no-bg"
                id="backup-create"
                layout="inline"
                submitIcon="plus"
                submitLabel={t("backup.create_button")}
              />
            )
          }
          title={t("backup.create_backup_heading")}
        >
          {state.createBlocked ? (
            <Raw html={t("backup.create_too_large", state.createBlocked)} />
          ) : (
            <p>{t("backup.create_backup_description")}</p>
          )}
        </ProseSection>

        <section>
          <div class="prose">
            <h2>{t("backup.existing_backups_heading")}</h2>
            <p>
              {state.storageZone
                ? t("backup.stored_in_zone", {
                    folder: state.backupFolder,
                    zone: state.storageZone,
                  })
                : t("backup.stored_in_folder", { folder: state.backupFolder })}
            </p>
          </div>
          {state.listingError ? (
            <p>
              <em>
                {t("backup.listing_error", { error: state.listingError })}
              </em>
            </p>
          ) : state.backups.length === 0 ? (
            <p>
              <em>{t("backup.no_backups_found")}</em>
            </p>
          ) : (
            <>
              <RetentionNote
                backups={state.backups}
                maxBackups={state.maxBackups}
              />
              {renderTable(backupsTable, state.backups)}
            </>
          )}
        </section>
      </>
    )}
    <ProseSection bare title={t("backup.restore_heading")}>
      <Raw html={t("backup.restore_console_description")} />
    </ProseSection>
  </>
);

/** Admin backup/restore page. */
export const adminBackupPage = dataPageRenderer(
  "backup",
  "backup.page_title",
  renderBody,
  true,
);
