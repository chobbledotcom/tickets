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

const withOrganicWake = once(async () => {
  const [
    { maintenanceDue },
    { ORGANIC_WAKE, tasksForWake },
    { MAINTENANCE_TASKS },
  ] = await Promise.all([
    import("#shared/maintenance/claims.ts"),
    import("#shared/maintenance/definition.ts"),
    import("#shared/maintenance/registry.ts"),
  ]);
  const names = tasksForWake(MAINTENANCE_TASKS, ORGANIC_WAKE).map(
    (task) => task.name,
  );
  return revisionQuery(maintenanceDue(names));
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
