// effects: pure
/**
 * In-memory settings cache state (loaded keys, values, and version stamp).
 * Kept apart from `#db/settings/cache.ts` so sync snapshot readers (such as
 * `settings.version`) never pull in the database client.
 */

import { publicPageRef } from "#db/public-page-reads.ts";
import { recordSettingRead } from "#db/settings-audit.ts";
import { registerCache } from "#shared/cache-registry.ts";

export type CacheState = {
  values: Map<string, string>;
  loaded: Set<string>;
  version: number;
};

const [getCacheState, setCacheState, clearCacheState] =
  publicPageRef<CacheState>(() => ({
    loaded: new Set(),
    values: new Map(),
    version: -1,
  }));

registerCache(() => ({
  entries: getCacheState().values.size,
  name: "settings",
}));

/** Read a raw string from the cache, or null when missing or unloaded. */
export const getRawCached = (key: string): string | null => {
  recordSettingRead(key);
  return getCacheState().values.get(key) ?? null;
};

export { clearCacheState, getCacheState, setCacheState };
