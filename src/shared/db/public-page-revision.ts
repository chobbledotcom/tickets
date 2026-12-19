import { queryOnePrimary } from "#db/client.ts";
import {
  isMissingMaintenanceTableError,
  isMissingSettingsTableError,
} from "#db/migrations/errors.ts";
import { MIGRATION_LOCK_KEY } from "#db/migrations/schema/version.ts";
import { CONTENT_REVISION_KEY } from "#db/revision-sql.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { once } from "#fp";
import { errorMessage } from "#shared/error-message.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";

type PageState = { revision: string; maintain: number };

const revisionQuery = (maintain: SqlStatement) =>
  sql`SELECT value || ':' || schema_version AS revision, (${maintain}) AS maintain
  FROM settings CROSS JOIN pragma_schema_version
  WHERE key = ${CONTENT_REVISION_KEY} AND EXISTS (
    SELECT 1 FROM settings WHERE key = ${CONFIG_KEYS.SETUP_COMPLETE} AND value = 'true'
  ) AND NOT EXISTS (SELECT 1 FROM settings WHERE key = ${MIGRATION_LOCK_KEY})`;

const REVISION_ONLY = revisionQuery(sql`0`);

/** A null key keeps the revision separate from all stored settings. */
export const settingsWithPageRevision = (query: SqlStatement) =>
  sql`${query} UNION ALL SELECT NULL, (SELECT revision FROM (${REVISION_ONLY}))`;

const withOrganicWake = once(async () => {
  const { maintenanceDue } = await import("#shared/maintenance/claims.ts");
  const { ORGANIC_WAKE, tasksForWake } = await import(
    "#shared/maintenance/definition.ts"
  );
  const { MAINTENANCE_TASKS } = await import("#shared/maintenance/registry.ts");
  return revisionQuery(
    maintenanceDue(tasksForWake(MAINTENANCE_TASKS, ORGANIC_WAKE)),
  );
});

/** The first request can arrive before setup or before the maintenance migrations. */
export const readPublicPageRevisionOrNull = async (
  checkMaintenance = false,
): Promise<PageState | null> => {
  const query = checkMaintenance ? await withOrganicWake() : REVISION_ONLY;
  try {
    return await queryOnePrimary<PageState>(query);
  } catch (error) {
    if (
      isMissingSettingsTableError(error) ||
      isMissingMaintenanceTableError(error) ||
      /no such column: (?:candidate\.)?completed_at\b/i.test(
        errorMessage(error),
      )
    )
      return null;
    throw error;
  }
};
