/**
 * Fetches only the keys not already resolved at the current settings version,
 * and decrypts only those. A moved version discards the whole cache.
 *
 * `invalidateCache` is the full reset. It is registered as the settings-table
 * invalidation hook, so any write through the db client puts the next reader
 * back on a clean footing.
 */

import { ADMIN_FEATURE_TRIGGERS } from "#db/migrations/schema/admin-feature-triggers.ts";
import { publicPageCache } from "#db/public-page-reads.ts";
import { applyKeys } from "#db/settings/apply.ts";
import {
  currentVersion,
  getCacheState,
  invalidateVersionProbe,
  mergeCacheEntries,
  primeSettingsVersion,
  readSettingEntries,
  resetCache,
  settingsQuery,
  settingsReadRefill,
} from "#db/settings/cache.ts";
import { clearCacheState } from "#db/settings/cache-state.ts";
import { resetSnapshot } from "#db/settings/snapshot.ts";
import { recordSettingsLoaded } from "#db/settings-audit.ts";
import { mapNotNullish, unique } from "#fp";
import {
  type CacheInvalidation,
  registerTableInvalidation,
} from "#shared/cache-registry.ts";
import { requireValue } from "#shared/required-value.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";

const fetchEntries = (keys: readonly string[]) =>
  settingsReadRefill.fetch(() => readSettingEntries(settingsQuery(keys)));

const pageEntries = (page: ReadonlyMap<string, string>, keys: string[]) =>
  mapNotNullish((key: string) => {
    const value = page.get(key);
    return value === undefined ? null : ([key, value] as const);
  })(keys);

/**
 * Load only the given config keys, fetching just the ones not already resolved
 * at the current settings version (one `WHERE key IN (...)` query) and
 * decrypting only those. A shared version newer than the cache stamp discards
 * the whole cache and reloads the requested keys.
 */
export const loadKeys = async (
  keys: readonly string[],
  stored?: ReadonlyMap<string, string>,
): Promise<void> => {
  // Record everything declared this request, regardless of cache state, so the
  // read audit compares against the full declared set (not just cache misses).
  recordSettingsLoaded(keys);
  // A warm isolate still needs fresh values for each public render.
  const page =
    publicPageCache() && getCacheState().version === -1
      ? (stored ??
        new Map(await fetchEntries([CONFIG_KEYS.SETTINGS_VERSION, ...keys])))
      : undefined;
  const version = page ? primeSettingsVersion(page) : await currentVersion();
  const cached = getCacheState();
  const s = cached.version === version ? cached : resetCache(version);
  const missing = unique([...keys]).filter((k) => !s.loaded.has(k));
  if (missing.length === 0) return;
  const entries = page
    ? pageEntries(page, missing)
    : await fetchEntries(missing);
  await applyKeys(missing, new Map([...s.values, ...entries]));
  mergeCacheEntries(entries, missing);
};

/** Full invalidation — clears raw cache AND resets snapshot to defaults. */
export const invalidateCache = (cause: CacheInvalidation = "manual"): void => {
  invalidateVersionProbe(cause);
  clearCacheState();
  resetSnapshot();
};

registerTableInvalidation(["settings"], invalidateCache);

for (const [table, triggers] of Map.groupBy(
  ADMIN_FEATURE_TRIGGERS,
  (trigger) => trigger.table,
)) {
  const whenColumns = unique(
    triggers.flatMap((trigger) =>
      requireValue(
        trigger.uses[table],
        `Trigger ${trigger.name} omits ${table}`,
      ),
    ),
  );
  registerTableInvalidation([table], invalidateVersionProbe, { whenColumns });
}
