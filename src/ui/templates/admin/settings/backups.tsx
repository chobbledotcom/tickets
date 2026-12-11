// effects: pure
/**
 * Admin backup/restore page template
 */

import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { requireValue } from "#shared/required-value.ts";
import type { StorageBackend } from "#shared/storage/config.ts";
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
  backups: BackupEntry[];
  /** Set when the dump cannot fit one request's subrequest allowance —
   *  the create button is replaced with an explanation.
   *
   *  @unread-fields dynamic-read: t('backup.create_too_large', state.createBlocked)
   *  interpolates available and needed by ICU placeholder name. */
  createBlocked: { available: number; needed: number } | null;
  encryptionKey: string;
  isRemote: boolean;
  /** True when the stored-backup read failed. */
  listingFailed: boolean;
  /** Maximum backups retained before the oldest is purged */
  maxBackups: number;
  storageBackend: StorageBackend;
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

const CreateBackupSection = ({
  state,
}: {
  state: BackupPageState;
}): JSX.Element | null =>
  state.storageBackend !== "none" ? (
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
  ) : null;

const STORAGE_NOTICE: Record<StorageBackend, (() => string) | null> = {
  bunny: null,
  local: () => t("backup.local_storage_notice"),
  none: () => t("backup.storage_not_configured"),
};

const MutedNote = ({ text }: { text: string }): JSX.Element => (
  <p>
    <em>{text}</em>
  </p>
);

const renderBody = (state: BackupPageState): JSX.Element => {
  const storageNotice = STORAGE_NOTICE[state.storageBackend];
  return (
    <>
      <CreateBackupSection state={state} />
      {!state.isRemote && (
        <MutedNote text={t("backup.local_database_warning")} />
      )}
      {storageNotice && <MutedNote text={storageNotice()} />}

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

      {state.storageBackend !== "none" && (
        <section>
          <div class="prose">
            <h2>{t("backup.existing_backups_heading")}</h2>
          </div>
          {state.listingFailed ? (
            <MutedNote text={t("backup.listing_error")} />
          ) : state.backups.length === 0 ? (
            <MutedNote text={t("backup.no_backups_found")} />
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
      )}
      <ProseSection bare title={t("backup.restore_heading")}>
        <Raw html={t("backup.restore_console_description")} />
      </ProseSection>
    </>
  );
};

/** Admin backup/restore page. */
export const adminBackupPage = dataPageRenderer(
  "backup",
  "backup.page_title",
  renderBody,
  true,
);
