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
import { createPrimaryCacheRefill } from "#db/primary-reads.ts";
import { type Condition, type Expr, valued } from "#db/select/expression.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import {
  type CacheState,
  getCacheState,
  setCacheState,
} from "#db/settings/cache-state.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { insertInto, type Write } from "#db/write.ts";
import type { CacheInvalidation } from "#shared/cache-registry.ts";
import { addPendingWork } from "#shared/pending-work.ts";
import { requestCache } from "#shared/request-cache.ts";
import { firstOf } from "#shared/required-value.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";

/** Keep the version and its setting values on the same primary-backed view. */
export const settingsReadRefill = createPrimaryCacheRefill();

export { type CacheState, getCacheState, setCacheState };

/**
 * Read the current `settings_version` counter straight from the DB (bypassing
 * the snapshot and the read audit — it is cache machinery, not an app setting).
 * The row is an integer once any write creates it. Before the first write on
 * a fresh database it is absent, which reads as version 0.
 */
export const getCurrentSettingsVersion = async (): Promise<number> => {
  const rows = await settingsReadRefill.fetch(() =>
    queryAll<{ value: string }>(
      sql`SELECT value FROM settings WHERE key = ${CONFIG_KEYS.SETTINGS_VERSION}`,
    ),
  );
  return Number.parseInt(rows[0]?.value ?? "0", 10);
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

export const currentVersion = async (): Promise<number> =>
  firstOf(await versionProbe.getAll(), "settings version probe is empty")[0];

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
};

/**
 * Mutate the in-memory raw cache in place. The version stamp, not this write,
 * decides reuse on the next load, so applying the new value is safe. This
 * keeps the rest of the request's reads consistent without forcing a reload.
 */
export const syncCache = (mutate: (state: CacheState) => void): void =>
  mutate(getCacheState());

/** Reset the raw cache to a fresh, empty state stamped at `version`. */
export const resetCache = (version: number): CacheState => {
  const fresh: CacheState = { loaded: new Set(), values: new Map(), version };
  setCacheState(fresh);
  return fresh;
};
