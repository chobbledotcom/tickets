import { queryOnePrimary } from "#db/client.ts";
import { isMissingSettingsTableError } from "#db/migrations/errors.ts";
import { MIGRATION_LOCK_KEY } from "#db/migrations/schema/version.ts";
import { CONTENT_REVISION_KEY } from "#db/revision-sql.ts";
import { sql } from "#db/sql.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";

const REVISION_QUERY = sql`SELECT json_extract(value, '$[0]') || ':' ||
    json_extract(value, '$[1]') || ':' || schema_version AS revision
  FROM settings CROSS JOIN pragma_schema_version
  WHERE key = ${CONTENT_REVISION_KEY} AND EXISTS (
    SELECT 1 FROM settings WHERE key = ${CONFIG_KEYS.SETUP_COMPLETE} AND value = 'true'
  ) AND NOT EXISTS (SELECT 1 FROM settings WHERE key = ${MIGRATION_LOCK_KEY})`;

/** An incomplete installation has no public revision.
 * SQLite's schema version covers changes to the schema itself. */
export const readPublicPageRevisionOrNull = async (): Promise<
  string | null
> => {
  const row = await queryOnePrimary<{ revision: string }>(REVISION_QUERY).catch(
    (error: unknown) => {
      if (isMissingSettingsTableError(error)) return null;
      throw error;
    },
  );
  return row?.revision ?? null;
};
