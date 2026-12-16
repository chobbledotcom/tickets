/**
 * Request-scoped SQL logging for the admin debug footer, plus an N+1 read
 * guard.
 *
 * The guard counts reads by their SQL text. Parameterized queries make a
 * per-row lookup loop run the *same* string N times. That is the N+1
 * signature for both sequential loops and Promise.all fan-outs.
 *
 * Crossing the threshold throws in dev and test, and reports via the error log
 * in production. A batched read is one round-trip and never reaches the guard.
 */

import { QUERY_LOG_SLOT, type QueryLogState } from "#db/query-log-read.ts";
import { isReadSql } from "#db/sql-text.ts";
import { addToTotal, lazyRef } from "#fp";
import { withLazyLogger } from "#shared/lazy-logger.ts";
import { shouldSuppressDebugLogs } from "#shared/log-settings.ts";
import { requestSlot, withRequestSlot } from "#shared/request-context.ts";
import type { PromiseTask } from "#shared/request-scoped.ts";
import {
  BUNNY_SUBREQUEST_LIMIT,
  countSubrequest,
} from "#shared/subrequest-budget.ts";

/** Mutate this request's state, allocated on first use. */
const withQueryLogState = (use: (state: QueryLogState) => void): void =>
  withRequestSlot(QUERY_LOG_SLOT, use);

/** Enable query logging and clear previous entries */
export const enableQueryLog = (): void =>
  withQueryLogState((state) => {
    // single-assignment-ignore: enables query logging on request slot
    state.enabled = true;
    // single-assignment-ignore: resets logged entries on request slot
    state.entries = [];
    // single-assignment-ignore: records request log start timestamp
    state.startTime = performance.now();
  });

/** Allow the admin debug footer to render the captured queries (staff-only). */
export const enableFooterDebug = (): void =>
  withQueryLogState((state) => {
    // single-assignment-ignore: enables debug footer flag on request slot
    state.footerVisible = true;
  });

/**
 * Max times one parameterized read can run as a separate round-trip within a
 * single request before the N+1 guard fires. Set above the worst legitimate
 * repeat in the suite. Lower it to catch smaller N+1s.
 */
export const N_PLUS_ONE_THRESHOLD = 25;

/**
 * Every statement inside a `withTransaction` holds the single primary write
 * connection open for another edge→primary round-trip. A chatty interactive
 * transaction is what the primary aborts as "Transaction timed-out".
 *
 * A plain batch is one round-trip however many statements it carries, and is
 * never counted. Put the chatty writes on it. That is the whole point.
 *
 * Work that grows with input size must prepare its reads outside the lock and
 * apply its writes as one batch. The high-water mark is recreateTable on
 * attendee_answers at 27 statements, and this sits above that.
 */
export const TRANSACTION_ROUNDTRIP_THRESHOLD = 30;

/**
 * Count one actual libsql client call and stop before call 51 reaches the
 * network. Unlike advisory N+1 reporting, this stays hard in production because
 * Bunny rejects the same request immediately afterwards anyway.
 *
 * `enforceBudget: false` exempts the call from the *budget* allowance only — the
 * reserve/allowance cap the migration runner sets below the real limit. The hard
 * round-trip limit below always applies: it mirrors Bunny's platform cap, which
 * no call, cleanup included, can exceed. A rollback bypasses our stricter
 * reserve, but is still blocked if it exceeds the platform limit (just as Bunny
 * rejects it).
 */
export const countDatabaseRoundTrip = (
  operation: string,
  enforceBudget = true,
): void => {
  countSubrequest("database", operation, enforceBudget);
  const state = requestSlot(QUERY_LOG_SLOT);
  if (!state) return;
  // single-assignment-ignore: increments request database round-trip counter
  state.databaseRoundTrips += 1;
  if (state.databaseRoundTrips <= BUNNY_SUBREQUEST_LIMIT) return;
  throw new Error(
    `Database round-trip limit exceeded: ${state.databaseRoundTrips} calls ` +
      `(limit ${BUNNY_SUBREQUEST_LIMIT}) in one request. ` +
      `Blocked operation: ${operation}`,
  );
};

/**
 * When true, an N+1 violation is reported via the error log instead of thrown.
 * Production (`src/edge.ts`) opts in so a real request is never killed. Dev and
 * tests stay in throw mode so the offending request fails loudly. Pass `null`
 * to reset to the default (throw).
 */
/* jscpd:ignore-start -- lazyRef setter wrapper coincidence */
const [getN1NotifyOnly, setN1NotifyOnly] = lazyRef<boolean>(() => false);

/** Switch the N+1 guard between throw (default) and notify-only (production). */
export const setN1GuardNotifyOnly = (value: boolean | null): void =>
  setN1NotifyOnly(value);
/* jscpd:ignore-end */

/**
 * Report a violation without a static `logger` import. The db client imports
 * query-log, and logger depends on the db client, so a static import creates a
 * cycle. The dynamic import mirrors `env.ts`'s `isReadOnly`.
 */
const notifyN1Violation = (detail: string): Promise<void> =>
  withLazyLogger(({ ErrorCode, logError }) =>
    logError({ code: ErrorCode.DB_QUERY, detail }),
  );

/**
 * Mirror the debug footer to the system logs: emit each SQL statement as it
 * completes, with its bound values omitted. The statement is parameterised, so
 * the string carries only `?` placeholders — never PII or secrets — exactly the
 * value-free view the admin footer renders. Whitespace is collapsed so a
 * multi-line statement logs on one line. Routed through `logDebug` (category
 * "SQL") so it honours standard debug-log suppression. The dynamic import
 * avoids the static cycle through the db client, mirroring
 * {@link notifyN1Violation}.
 */
export const logCompletedSql = async (sql: string): Promise<void> => {
  if (shouldSuppressDebugLogs()) return;
  const { logDebug } = await import("#shared/logger.ts");
  logDebug("SQL", sql.replace(/\s+/g, " ").trim());
};

/**
 * Surface a guard violation. Throw in dev and test so the offending request
 * fails loudly. Report via the error log in production (see
 * {@link setN1GuardNotifyOnly}) so production never aborts a real request.
 * Shared by the N+1 read guard and the interactive-transaction round-trip
 * guard.
 */
const reportGuardViolation = (detail: string): void => {
  if (getN1NotifyOnly()) {
    void notifyN1Violation(detail);
  } else {
    throw new Error(detail);
  }
};

/**
 * Count a read round-trip within a request and fire once, exactly when the
 * count crosses the threshold. Writes and queries outside a request scope (the
 * fallback state, for example startup migrations) are never counted.
 */
const enforceN1Guard = (state: QueryLogState, sql: string): void => {
  if (!isReadSql(sql)) return;
  const count = addToTotal(state.readCounts, sql, 1);
  if (count !== N_PLUS_ONE_THRESHOLD + 1) return;
  reportGuardViolation(
    `N+1 query detected: same read ran ${count} times (limit ${N_PLUS_ONE_THRESHOLD}) in one request: ${sql}`,
  );
};

/**
 * Count a statement within one interactive transaction and fire once, exactly
 * when the running count crosses the threshold. Only enforced inside a request
 * scope — startup migrations rebuild tables in one big transaction outside any
 * request, so they are never counted. `count` is the running per-transaction
 * statement count.
 */
export const enforceTransactionRoundTripGuard = (
  count: number,
  sql: string,
): void => {
  if (!requestSlot(QUERY_LOG_SLOT)) return;
  if (count !== TRANSACTION_ROUNDTRIP_THRESHOLD + 1) return;
  reportGuardViolation(
    `Interactive transaction too chatty: ${count} statements ` +
      `(limit ${TRANSACTION_ROUNDTRIP_THRESHOLD}) held the write lock open — ` +
      "prepare reads outside the transaction and apply the writes as one batch. " +
      `Last statement: ${sql}`,
  );
};

/**
 * Run an async DB operation, enforcing the N+1 read guard and logging it when
 * footer tracking is active.
 */
export const trackSql = async <T>(
  sql: string | string[],
  fn: PromiseTask<T>,
): Promise<T> => {
  const state = requestSlot(QUERY_LOG_SLOT);
  if (state && typeof sql === "string") enforceN1Guard(state, sql);
  const sqls = typeof sql === "string" ? [sql] : sql;
  const start = performance.now();
  const result = await fn();
  const durationMs = performance.now() - start;
  if (state?.enabled) {
    // single-assignment-ignore: appends completed query entries to request log
    state.entries.push(
      ...sqls.map((sql) => ({ durationMs, sql, startedAtMs: start })),
    );
  }
  for (const sql of sqls) void logCompletedSql(sql);
  return result;
};
