// effects: pure
/**
 * In-memory settings cache state (loaded keys, values, and version stamp).
 * Kept apart from `#db/settings/cache.ts` so sync snapshot readers (such as
 * `settings.version`) never pull in the database client.
 */

import { lazyRef } from "#fp";
import { registerCache } from "#shared/cache-registry.ts";

export type CacheState = {
  values: Map<string, string>;
  loaded: Set<string>;
  version: number;
};

const [getCacheState, setCacheState] = lazyRef<CacheState>(() => ({
  loaded: new Set(),
  values: new Map(),
  version: -1,
}));

registerCache(() => ({
  entries: getCacheState().values.size,
  name: "settings",
}));

export { getCacheState, setCacheState };
