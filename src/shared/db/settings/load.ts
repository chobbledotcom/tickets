/**
 * Fetches only the keys not already resolved at the current settings version,
 * and decrypts only those. A moved version discards the whole cache.
 *
 * `invalidateCache` is the full reset. It is registered as the settings-table
 * invalidation hook, so any write through the db client puts the next reader
 * back on a clean footing.
 */

import { queryAll } from "#db/client.ts";
import { applyKeys } from "#db/settings/apply.ts";
import {
  currentVersion,
  getCacheState,
  invalidateVersionProbe,
  resetCache,
  settingsReadRefill,
} from "#db/settings/cache.ts";
import { clearCacheState } from "#db/settings/cache-state.ts";
import { resetSnapshot } from "#db/settings/snapshot.ts";
import { recordSettingsLoaded } from "#db/settings-audit.ts";
import { sql, sqlList } from "#db/sql.ts";
import { unique } from "#fp";
import {
  type CacheInvalidation,
  registerTableInvalidation,
} from "#shared/cache-registry.ts";

/**
 * Load only the given config keys, fetching just the ones not already resolved
 * at the current settings version (one `WHERE key IN (...)` query) and
 * decrypting only those. A shared version newer than the cache stamp discards
 * the whole cache and reloads the requested keys.
 */
export const loadKeys = async (keys: readonly string[]): Promise<void> => {
  // Record everything declared this request, regardless of cache state, so the
  // read audit compares against the full declared set (not just cache misses).
  recordSettingsLoaded(keys);
  const version = await currentVersion();
  const cached = getCacheState();
  const s = cached.version === version ? cached : resetCache(version);
  const missing = unique([...keys]).filter((k) => !s.loaded.has(k));
  if (missing.length === 0) return;
  const rows = await settingsReadRefill.fetch(() =>
    queryAll<{ key: string; value: string }>(
      sql`SELECT key, value FROM settings WHERE key IN (${sqlList(missing)})`,
    ),
  );
  for (const row of rows) {
    // single-assignment-ignore: caches fetched setting row in place
    s.values.set(row.key, row.value);
  }
  await applyKeys(missing, s.values);
  for (const key of missing) {
    // single-assignment-ignore: marks setting key loaded in cache
    s.loaded.add(key);
  }
};

/** Full invalidation — clears raw cache AND resets snapshot to defaults. */
export const invalidateCache = (cause: CacheInvalidation = "manual"): void => {
  invalidateVersionProbe(cause);
  clearCacheState();
  resetSnapshot();
};

registerTableInvalidation(["settings"], invalidateCache);
