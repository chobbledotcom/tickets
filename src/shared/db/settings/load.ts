import { runWithPrimaryReads } from "#db/primary-reads.ts";
import { publicPageCache } from "#db/public-page-reads.ts";
import { resolveKeys } from "#db/settings/apply.ts";
import {
  currentVersion,
  invalidateVersionProbe,
  publishSettings,
  readSettingEntries,
  settingsQuery,
  settingsReadRefill,
  settingsWithEntries,
  versionNumber,
} from "#db/settings/cache.ts";
import {
  type CacheState,
  clearCacheState,
  emptySettings,
  getSharedState,
  requestSettings,
} from "#db/settings/cache-state.ts";
import { recordSettingsLoaded } from "#db/settings-audit.ts";
import { iterateUntilAsync, mapNotNullish, unique } from "#fp";
import {
  type CacheInvalidation,
  registerTableInvalidation,
} from "#shared/cache-registry.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";

/** The same statement must supply the values and their revision. */
const readBatch = async (keys: readonly string[]) => {
  const query = settingsQuery([CONFIG_KEYS.SETTINGS_VERSION, ...keys]);
  const entries = await settingsReadRefill.fetch(() =>
    readSettingEntries(query),
  );
  return new Map(entries);
};

const batchVersion = (values: ReadonlyMap<string, string>) =>
  versionNumber(values.get(CONFIG_KEYS.SETTINGS_VERSION));

const resolveBatch = async (
  base: CacheState,
  keys: readonly string[],
  values: ReadonlyMap<string, string>,
): Promise<CacheState> => {
  const entries = mapNotNullish((key: string) => {
    const value = values.get(key);
    return value === undefined ? null : ([key, value] as const);
  })(keys);
  const fields = await resolveKeys(values, keys);
  return settingsWithEntries(base, entries, keys, fields, batchVersion(values));
};

/** A later load in the same request must not lose earlier declarations. */
const requestedKeys = (keys: string[], version: number) => {
  const previous = publicPageCache() ? getSharedState() : requestSettings();
  return previous && previous.version !== version
    ? unique([...previous.loaded, ...keys])
    : keys;
};

const loadGeneration = async (
  cached: CacheState,
  keys: string[],
  stored?: ReadonlyMap<string, string>,
): Promise<CacheState> => {
  if (cached.version === -1 && (keys.length > 0 || publicPageCache())) {
    const first = requestedKeys(keys, cached.version);
    const values = stored ?? (await readBatch(first));
    return resolveBatch(emptySettings(), first, values);
  }
  const version = Math.max(cached.version, await currentVersion());
  const base = version === cached.version ? cached : emptySettings(version);
  const wanted = requestedKeys(keys, version);
  const missing = wanted.filter((key) => !base.loaded.has(key));
  if (missing.length === 0) return base;
  const values = await readBatch(missing);
  const revision = batchVersion(values);
  if (revision === version) return resolveBatch(base, missing, values);

  // A peer can commit between the probe and the refill. Do not mix rows from
  // two revisions or let a replica move the revision back.
  const all = requestedKeys(keys, revision);
  const complete =
    revision > version && missing.length === all.length
      ? values
      : await runWithPrimaryReads(() => readBatch(all));
  return resolveBatch(emptySettings(), all, complete);
};

/** Publish only if no other load or write replaced the starting generation. */
export const loadKeys = async (
  keys: readonly string[],
  stored?: ReadonlyMap<string, string>,
): Promise<void> => {
  recordSettingsLoaded(keys);
  const requested = unique([...keys]);
  await iterateUntilAsync(getSharedState(), async (base) => {
    const resolved = await loadGeneration(base, requested, stored);
    const current = getSharedState();
    if (base !== current) return { done: false, next: current };
    publishSettings(resolved);
    return { done: true, value: undefined };
  });
};

/** Full invalidation — clears raw cache AND resets snapshot to defaults. */
export const invalidateCache = (cause: CacheInvalidation = "manual"): void => {
  invalidateVersionProbe(cause);
  clearCacheState();
};

registerTableInvalidation(["settings"], invalidateCache);
