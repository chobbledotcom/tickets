import { encrypt } from "#crypto/encryption.ts";
import { storedFeatureEnabledSql } from "#db/admin-feature-sql.ts";
import { executeWithoutCacheInvalidation } from "#db/client.ts";
import { invalidateListingsCache } from "#db/listings/records.ts";
import { and, equalIf, valued } from "#db/select/expression.ts";
import {
  publishStoredSetting,
  storedVersion,
  upsertSettingsWithVersion,
} from "#db/settings/raw-writes.ts";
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
  const allowed = and(
    equalIf(storedVersion(), expectedVersion),
    defaults.usesLogistics === undefined ||
      valued<boolean>(storedFeatureEnabledSql("logistics")),
  );
  const result = await executeWithoutCacheInvalidation(
    upsertSettingsWithVersion(
      [[CONFIG_KEYS.LISTING_DEFAULTS, encrypted]],
      allowed,
    ),
  );
  if (result.rowsAffected === 0) return false;
  publishStoredSetting(CONFIG_KEYS.LISTING_DEFAULTS, encrypted, plain);
  invalidateListingsCache();
  return true;
};
