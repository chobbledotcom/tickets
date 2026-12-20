/** The database row holds the active task name. An empty name releases it. */

import { executeWithoutCacheInvalidation } from "#db/client.ts";
import { type Expr, equal, equalIf, valued } from "#db/select/expression.ts";
import { tables } from "#db/select/tables.ts";
import { publishStoredSetting } from "#db/settings/raw-writes.ts";
import { sql } from "#db/sql.ts";
import { insertInto, update } from "#db/write.ts";
import { t } from "#i18n";
import { staleEditMessage } from "#shared/flash-context.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";

/** The stored settings version, or 0 when no version row exists. */
const storedVersion = (): Expr<number> =>
  valued(
    sql`CAST(COALESCE((SELECT value FROM settings WHERE key = ${CONFIG_KEYS.SETTINGS_VERSION}), '0') AS INTEGER)`,
  );

/* jscpd:ignore-start -- simple error result literal coincidence */
const staleTask = (): { error: string; ok: false } => ({
  error: staleEditMessage(t("error.settings_changed")),
  ok: false,
});
/* jscpd:ignore-end */

/** Claim the task and check the form revision in one statement. */
export const withCurrentTask = async <T>(
  taskName: string,
  fn: () => Promise<T>,
  expectedVersion?: number | null,
): Promise<{ ok: true; value: T } | { ok: false; error: string }> => {
  if (expectedVersion === null) return staleTask();
  // Ensure the row exists (no-op if already present)
  await executeWithoutCacheInvalidation(
    insertInto(
      tables.settings,
      { key: CONFIG_KEYS.CURRENT_TASK, value: "" },
      { or: "IGNORE" },
    ),
  );
  // Atomic claim: only succeeds when no task is running
  const claim = await executeWithoutCacheInvalidation(
    update(tables.settings, { value: taskName }).where((row) => [
      equal(row.key, CONFIG_KEYS.CURRENT_TASK),
      equal(row.value, ""),
      equalIf(storedVersion(), expectedVersion),
    ]),
  );
  if (claim.rowsAffected === 0) {
    const version = await executeWithoutCacheInvalidation(
      sql`SELECT ${storedVersion()} AS value`,
    );
    const currentVersion = Number(version.rows[0]?.value);
    return expectedVersion !== undefined && expectedVersion !== currentVersion
      ? staleTask()
      : { error: t("error.settings_busy"), ok: false };
  }
  publishStoredSetting(CONFIG_KEYS.CURRENT_TASK, taskName);
  try {
    const value = await fn();
    return { ok: true, value };
  } finally {
    // The lock is not an edit. A failed task must leave its form valid.
    await executeWithoutCacheInvalidation(
      update(tables.settings, { value: "" }).where({
        key: CONFIG_KEYS.CURRENT_TASK,
      }),
    );
    publishStoredSetting(CONFIG_KEYS.CURRENT_TASK, "");
  }
};
