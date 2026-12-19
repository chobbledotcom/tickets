import { encrypt } from "#crypto/encryption.ts";
import { storedFeatureEnabledSql } from "#db/admin-feature-sql.ts";
import { executeWithoutCacheInvalidation } from "#db/client.ts";
import { invalidateListingsCache } from "#db/listings/records.ts";
import { and, equalIf, valued } from "#db/select/expression.ts";
import { storedVersion } from "#db/settings/current-task.ts";
import { publishStoredSetting } from "#db/settings/raw-writes.ts";
import { sql } from "#db/sql.ts";
import {
  type ListingDefaults,
  serializeListingDefaults,
} from "#shared/listing-defaults.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";

/** Both rows must pass the same check. A stale form must not advance the version. */
export const updateListingDefaults = async (
  defaults: ListingDefaults,
  expectedVersion?: number,
): Promise<boolean> => {
  const plain = serializeListingDefaults(defaults);
  const encrypted = await encrypt(plain);
  const version = storedVersion();
  const allowed = and(
    equalIf(version, expectedVersion),
    defaults.usesLogistics === undefined ||
      valued<boolean>(storedFeatureEnabledSql("logistics")),
  );
  const statement = sql`INSERT INTO settings (key, value)
    SELECT key, value FROM (
      SELECT ${CONFIG_KEYS.LISTING_DEFAULTS} AS key, ${encrypted} AS value
      UNION ALL SELECT ${CONFIG_KEYS.SETTINGS_VERSION}, ${version} + 1
    )
    WHERE ${allowed}
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`;
  const result = await executeWithoutCacheInvalidation(statement);
  if (result.rowsAffected === 0) return false;
  publishStoredSetting(CONFIG_KEYS.LISTING_DEFAULTS, encrypted, plain);
  invalidateListingsCache();
  return true;
};
