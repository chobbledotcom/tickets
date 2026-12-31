/**
 * Running the migrations that are still outstanding: which ones are missing,
 * how each one is applied and re-checked, and how partial progress is kept.
 */

import { errorMessage } from "#shared/error-message.ts";
import { collectItemsAsync } from "#shared/fp/cells.ts";
import { logDebug } from "#shared/logger/index.ts";
import { retryWithBackoff } from "#shared/retry.ts";
import {
  BUNNY_SUBREQUEST_LIMIT,
  getSubrequestRemaining,
  hasSubrequestBudget,
  SubrequestBudgetError,
  withSubrequestAllowance,
} from "#shared/subrequest-budget.ts";
import { loadMigrations } from "./context.ts";
import { combinedFailures } from "./errors.ts";
import {
  getAppliedMigrationIds,
  markMigrationsApplied,
  recordCompletedProgress,
  writeSchemaMarkers,
} from "./markers.ts";
import { MIGRATION_IDS } from "./registry.ts";
import { verifyCurrentAppSchema } from "./schema-sync.ts";
import type { Migration } from "./types.ts";

/**
 * Round-trips held back so recording progress and releasing the lock always
 * fit, even when the migrations fill the request's subrequest budget.
 *
 * Without the reserve, a batch that spends the whole budget cannot write its
 * progress markers or release the lock. The database then makes no forward
 * progress and stays locked until the TTL expires. Every reload in that window
 * is turned away and re-runs the same over-budget batch.
 */
const MIGRATION_BOOKKEEPING_RESERVE = 5;

/** The migrations whose ids are not yet recorded as applied, in run order.
 *  Checks the ids first so the implementations only load when at least one
 *  migration is actually missing. */
export const missingMigrations = async (): Promise<Migration[]> => {
  const applied = await getAppliedMigrationIds();
  if (MIGRATION_IDS.every((id) => applied.has(id))) return [];
  return (await loadMigrations()).filter(
    (migration) => !applied.has(migration.id),
  );
};

export const baselineCurrentSchemaIfNeeded = async (): Promise<void> => {
  const missing = await missingMigrations();
  if (missing.length === 0) return;

  await verifyCurrentAppSchema();
  logDebug(
    "Migration",
    `Baselining ${missing.length} already-applied migration(s)`,
  );
  await markMigrationsApplied(missing);
};

/**
 * Backoff before each re-attempt of a migration's verify(). Its length is the
 * number of retries.
 *
 * The snapshot is pinned to the primary to dodge replica lag. A fresh primary
 * connection can still briefly observe the pre-DDL schema, so a new column
 * reads as missing and verify() throws spuriously. A short backoff lets the
 * schema settle within the same request instead of returning 503. A genuine
 * defect stays missing across every attempt.
 */
export const VERIFY_RETRY_BACKOFF_MS = [50, 150, 350] as const;

/**
 * Run a migration's verify(), retrying a transient failure (read-your-writes
 * lag on the just-applied DDL) on a fresh schema snapshot before giving up.
 */
export const verifyMigrationWithRetry = (migration: Migration): Promise<void> =>
  retryWithBackoff(
    () => migration.verify(),
    VERIFY_RETRY_BACKOFF_MS,
    (error, { attempt, willRetry }) => {
      // A spent subrequest budget is not a transient lag: retrying just burns
      // the reserve. Propagate so the batch stops and its progress is recorded.
      if (error instanceof SubrequestBudgetError) throw error;
      if (!willRetry) return;
      logDebug(
        "Migration",
        `verify ${migration.id} failed on attempt ${attempt + 1}, retrying: ${errorMessage(
          error,
        )}`,
      );
    },
  );

/**
 * Apply a migration: run up(), then verify() with retries. If all retries fail,
 * re-run up() once and verify again. This repairs an up() that skipped a write
 * on a lagged schema snapshot (see VERIFY_RETRY_BACKOFF_MS). Re-running is safe
 * because up() is idempotent.
 *
 * The re-run waits until verify()'s retries finish and never fires on the first
 * miss. Some migrations recopy whole tables (for example, free-text questions),
 * so pure verify lag must not re-run up() and risk the budget.
 */
export const applyMigrationWithRetry = async (
  migration: Migration,
): Promise<void> => {
  await migration.up();
  try {
    await verifyMigrationWithRetry(migration);
  } catch (error) {
    // Re-running up() to repair a lagged snapshot only helps a transient miss.
    // An over-budget request has no budget left for a second up(). Propagate
    // the signal to stop the batch instead.
    if (error instanceof SubrequestBudgetError) throw error;
    logDebug(
      "Migration",
      `verify ${migration.id} still failing after retries, re-running up(): ${errorMessage(
        error,
      )}`,
    );
    await migration.up();
    await verifyMigrationWithRetry(migration);
  }
};

/** Apply each pending migration in turn, returning the ones that finished and
 *  any real failure. Stops early — leaving the rest for the next request — once
 *  the reserved subrequest budget is reached. */
const applyUntilBudgetSpent = async (
  pending: Migration[],
): Promise<{ completed: Migration[]; error?: { thrown: unknown } }> => {
  const { items: completed, result: error } = await collectItemsAsync<
    Migration,
    { thrown: unknown } | undefined
  >(async (emit) => {
    for (const migration of pending) {
      logDebug(
        "Migration",
        `Running ${migration.id}: ${migration.description}`,
      );
      try {
        await applyMigrationWithRetry(migration);
      } catch (thrown) {
        // Out of budget: stop here so the caller records what finished and the
        // next request continues. The half-applied migration is idempotent, so
        // it re-runs cleanly from the top next time. Either refusal lands here:
        // a statement blocked at the cap, and a migration that opens a
        // transaction whose rollback reserve no longer fits.
        if (thrown instanceof SubrequestBudgetError) return;
        return { thrown };
      }
      emit(migration);
    }
    return;
  });
  return error === undefined ? { completed } : { completed, error };
};

/**
 * Apply the outstanding migrations, returning the ones that finished this
 * request.
 *
 * On the edge each request has a fixed subrequest budget. The run is capped to
 * leave {@link MIGRATION_BOOKKEEPING_RESERVE} round-trips for the caller to
 * record progress and release the lock. When that cap is reached, the run
 * stops and returns fewer migrations than `pending`, so the caller continues on
 * the next request. Off the edge (a CLI or backup run with no request budget)
 * there is no cap and every migration runs. A genuine migration failure throws
 * after finished migrations are recorded so their progress is not lost.
 */
export const runPendingMigrations = async (
  pending: Migration[],
  lockToken: string,
): Promise<Migration[]> => {
  const run = async () => {
    if (hasSubrequestBudget()) {
      const budget = Math.max(
        1,
        getSubrequestRemaining().database - MIGRATION_BOOKKEEPING_RESERVE,
      );
      return await withSubrequestAllowance(
        { database: budget, external: BUNNY_SUBREQUEST_LIMIT, total: budget },
        () => applyUntilBudgetSpent(pending),
      );
    }
    return await applyUntilBudgetSpent(pending);
  };
  const { completed, error } = await run();
  if (error !== undefined) {
    // Keep successful progress when a later migration fails. This records
    // outside the capped allowance above, so the reserve pays for it.
    if (completed.length > 0) {
      try {
        await recordCompletedProgress(completed, lockToken);
      } catch (markerError) {
        throw combinedFailures(
          "Database migration failed and completed progress could not be recorded.",
          error.thrown,
          markerError,
        );
      }
    }
    throw error.thrown;
  }
  return completed;
};

/**
 * Stale markers with nothing pending happen two ways. A previous run died
 * after recording its migrations but before refreshing the markers, so
 * verification passes and we rewrite the markers. Otherwise, SCHEMA changed
 * without a named migration, so verification fails and we refuse to guess.
 */
export const restoreStaleSchemaMarkers = async (): Promise<void> => {
  try {
    await verifyCurrentAppSchema();
  } catch (error) {
    const detail = errorMessage(error);
    throw new Error(
      "Database schema markers are stale, no named migrations are pending, " +
        `and the live schema does not match (${detail}). ` +
        "Every SCHEMA change must ship with a new entry in MIGRATIONS.",
    );
  }
  logDebug("Migration", "Schema verified; restoring stale schema markers");
  await writeSchemaMarkers();
};
