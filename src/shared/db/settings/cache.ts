/**
 * `loaded` records keys resolved present *or* absent, so a partial `loadKeys`
 * never re-queries one it already fetched.
 *
 * Freshness is decided by a shared version stamp, not a wall-clock TTL. Every
 * write bumps the counter, and each request probes it once. A change saved on
 * one warm isolate reaches every other isolate on its next request. The
 * common no-change path skips the reload.
 */

import { executeWithoutCacheInvalidation, queryAll } from "#db/client.ts";
import { fillRows } from "#db/fill-together.ts";
import { createPrimaryCacheRefill } from "#db/primary-reads.ts";
import { settingsWithPageRevision } from "#db/public-page-revision.ts";
import { type Condition, type Expr, valued } from "#db/select/expression.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import {
  type CacheState,
  getCacheState,
  setCacheState,
} from "#db/settings/cache-state.ts";
import { isSqlStatement, type SqlStatement, sql, sqlList } from "#db/sql.ts";
import { insertInto, type Write } from "#db/write.ts";
import { mapNotNullish } from "#fp";
import type { CacheInvalidation } from "#shared/cache-registry.ts";
import { addPendingWork } from "#shared/pending-work.ts";
import { requestCache } from "#shared/request-cache.ts";
import {
  currentRequestStore,
  writeRequestField,
} from "#shared/request-context.ts";
import { firstOf } from "#shared/required-value.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";

/** Keep the version and its setting values on the same primary-backed view. */
export const settingsReadRefill = createPrimaryCacheRefill();

export { type CacheState, getCacheState, setCacheState };

export const settingsQuery = (
  keys: readonly string[] | SqlStatement,
): SqlStatement =>
  sql`SELECT key, value FROM settings WHERE key IN (${isSqlStatement(keys) ? keys : sqlList(keys)})`;

export type SettingRow = { key: string; value: string };
type OpeningRow = SettingRow | { key: null; value: string | null };

const takeSettings = mapNotNullish(({ key, value }: OpeningRow) => {
  if (key !== null) return [key, value] as const;
  writeRequestField("publicPageOpening", { revision: value });
  return null;
});

export const readSettingEntries = async (query: SqlStatement) => {
  if (currentRequestStore()?.publicPageOpening === "pending") {
    const rows = await queryAll<OpeningRow>(settingsWithPageRevision(query));
    return takeSettings(rows);
  }
  const rows = await queryAll<SettingRow>(query);
  return rows.map(({ key, value }) => [key, value] as const);
};

const versionNumber = (value: string | undefined): number =>
  Number.parseInt(value ?? "0", 10);

const VERSION_QUERY = sql`SELECT value FROM settings WHERE key = ${CONFIG_KEYS.SETTINGS_VERSION}`;

/**
 * Read the current `settings_version` counter straight from the DB (bypassing
 * the snapshot and the read audit — it is cache machinery, not an app setting).
 * The row is an integer once any write creates it. Before the first write on
 * a fresh database it is absent, which reads as version 0.
 */
export const getCurrentSettingsVersion = async (): Promise<number> => {
  const rows = await settingsReadRefill.fetch(() =>
    queryAll<{ value: string }>(VERSION_QUERY),
  );
  return versionNumber(rows[0]?.value);
};

/**
 * Per-request memoised probe of the version counter. Inside a request, every
 * later `loadKeys` shares the first read (one tiny query). Outside a request
 * (tests, boot, CLI), each call probes fresh. Starting it early
 * (`prefetchVersion`) overlaps it with request setup.
 */
const versionProbe = requestCache<number>(async () => [
  await getCurrentSettingsVersion(),
]);

const primeVersion = (value: string | undefined) => {
  const version = versionNumber(value);
  versionProbe.prime([version]);
  return version;
};

export const settingsVersionRead = fillRows<{ value: string }>(
  VERSION_QUERY,
  ([row]) => primeVersion(row?.value),
  settingsReadRefill.needsPrimary,
);

/** A public page reads its version and its settings in one statement. */
export const primeSettingsVersion = (values: ReadonlyMap<string, string>) =>
  primeVersion(values.get(CONFIG_KEYS.SETTINGS_VERSION));

export const currentVersion = async (): Promise<number> =>
  firstOf(await versionProbe.getAll(), "settings version probe is empty")[0];

/** Pin subsequent settings probes and refills to the primary while replicas catch up. */
export const markSettingsWritten = (): void => {
  settingsReadRefill.afterInvalidation(true);
};

/** Clear the request memo so a settings write reloads version and values from primary. */
export const invalidateVersionProbe = (
  cause: CacheInvalidation = "manual",
): void => {
  settingsReadRefill.afterInvalidation(cause === "write");
  versionProbe.invalidate();
};

/** Start fetching the settings version early in a request so the tiny query
 *  overlaps request setup. `loadKeys` awaits it. */
export const prefetchVersion = (): void => {
  // Pending work so early returns that skip loadKeys still settle the probe
  // before responding — Bunny kills post-response fetches.
  addPendingWork(
    versionProbe.getAll().catch(() => {
      // A fresh install has no settings table, so loadKeys re-fetches.
    }),
  );
};

/** The conditions of a setting rewrite. The row is added only where `when`
 *  holds, and a stored row changes only where `where` holds. */
type SettingGuard = {
  when?: Condition;
  where?: (row: Node<"settings">) => Condition;
};

/** The write of one setting. A new key takes `initial`. A stored key takes the
 *  value that `next` makes from its stored value. */
export const settingRewrite = (
  key: string,
  initial: string,
  next: (stored: Expr<string>) => SqlStatement,
  guard: SettingGuard = {},
): Write<"settings"> => {
  const { where, ...insertGuard } = guard;
  return insertInto(
    tables.settings,
    { key, value: initial },
    {
      ...insertGuard,
      onConflict: {
        on: ["key"],
        set: (row) => ({ value: valued<string>(next(row.value)) }),
        ...(where === undefined ? {} : { where }),
      },
    },
  );
};

/**
 * Atomically increment the shared `settings_version` counter. Every settings
 * write calls this so other isolates notice the change on their next request.
 * It bypasses cache invalidation (the writer maintains its cache in-place)
 * and, crucially, does not recurse through `writeRaw`, so a bump never bumps
 * again.
 */
export const settingsVersionIncrement = (): SqlStatement =>
  settingRewrite(
    CONFIG_KEYS.SETTINGS_VERSION,
    "1",
    (stored) => sql`CAST(${stored} AS INTEGER) + 1`,
  );

export const bumpSettingsVersion = async (): Promise<void> => {
  await executeWithoutCacheInvalidation(settingsVersionIncrement());
  markSettingsWritten();
};

/**
 * Replace the in-memory raw cache with `entries` merged in and `loadedKeys`
 * marked loaded. A null value drops that key from `values`. The version stamp
 * decides reuse on the next load. Updating the cache keeps later reads in this
 * request consistent without a reload.
 */
export const mergeCacheEntries = (
  entries: readonly (readonly [string, string | null])[],
  loadedKeys: readonly string[] = entries.map(([key]) => key),
): CacheState => {
  const current = getCacheState();
  const deleted = new Set(
    entries.filter(([, value]) => value === null).map(([key]) => key),
  );
  const added = entries.filter(
    (entry): entry is readonly [string, string] => entry[1] !== null,
  );
  const next: CacheState = {
    loaded: new Set([...current.loaded, ...loadedKeys]),
    values: new Map([
      ...[...current.values].filter(([key]) => !deleted.has(key)),
      ...added,
    ]),
    version: current.version,
  };
  setCacheState(next);
  return next;
};

/** Reset the raw cache to a fresh, empty state stamped at `version`. */
export const resetCache = (version: number): CacheState => {
  const fresh: CacheState = { loaded: new Set(), values: new Map(), version };
  setCacheState(fresh);
  return fresh;
};
