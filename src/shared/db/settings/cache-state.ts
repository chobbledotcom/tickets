// effects: pure
/**
 * In-memory settings cache state (loaded keys, values, and version stamp).
 * Kept apart from `#db/settings/cache.ts` so sync snapshot readers (such as
 * `settings.version`) never pull in the database client.
 */

import { publicPageCache, publicPageRef } from "#db/public-page-reads.ts";
import type { SettingsData } from "#db/settings/snapshot.ts";
import { recordSettingRead } from "#db/settings-audit.ts";
import { registerCache } from "#shared/cache-registry.ts";
import { currentRequestStore } from "#shared/request-context.ts";

export type CacheState = {
  readonly fields: Readonly<Partial<SettingsData>>;
  readonly values: ReadonlyMap<string, string>;
  readonly loaded: ReadonlySet<string>;
  readonly version: number;
};

export const emptySettings = (version = -1): CacheState => ({
  fields: {},
  loaded: new Set(),
  values: new Map(),
  version,
});

const [getSharedState, setSharedState, resetState] =
  publicPageRef(emptySettings);
const view = Symbol();

/** Public pages already have their own cache. Other requests keep the exact
 * snapshot that their last load published, even across an await. */
const requestViews = () =>
  publicPageCache() ? undefined : currentRequestStore()?.cache;

export const requestSettings = (): CacheState | undefined =>
  requestViews()?.get(view) as CacheState | undefined;

export const getCacheState = (): CacheState =>
  requestSettings() ?? getSharedState();

export const setCacheState = (state: CacheState, base?: CacheState): void => {
  if (!base || base === getSharedState()) setSharedState(state);
  // single-assignment-ignore: Pin the published snapshot to this request.
  requestViews()?.set(view, state);
};

export const clearCacheState = (): void => {
  resetState();
  // single-assignment-ignore: Drop the active request's snapshot.
  requestViews()?.delete(view);
};

registerCache(() => ({
  entries: getCacheState().values.size,
  name: "settings",
}));

/** Read a raw string from the cache, or null when missing or unloaded. */
export const getRawCached = (key: string): string | null => {
  recordSettingRead(key);
  return getCacheState().values.get(key) ?? null;
};

export { getSharedState };
