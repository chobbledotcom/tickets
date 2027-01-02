/**
 * 404 rate limiting for token URLs. Unlike login_attempts, this counts DISTINCT
 * tokens in a tumbling window, so repeated hits on the same invalid token do
 * not add up.
 *
 * `recent_tokens` is merged inside the database by the recording statement and
 * never read back into JS.
 *
 * There is deliberately no per-attempt timestamp. One `window_start` enforces
 * the limit, and storing less keeps the timing of individual invalid-link
 * clicks off disk.
 */

import { hmacHash } from "#crypto/hashing.ts";
import {
  clearAttemptsFor,
  lockoutActive,
  makeAttemptRecorder,
} from "#db/attempt-lockout.ts";
import { queryOne } from "#db/client.ts";
import {
  atLeast,
  greaterThan,
  lessThan,
  valued,
  when,
  wholeCondition,
} from "#db/select/expression.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql, sqlName } from "#db/sql.ts";
import { type Changes, insertInto } from "#db/write.ts";
import {
  MAX_TOKEN_404S,
  TOKEN_LOCKOUT_MS,
  TOKEN_WINDOW_MS,
} from "#shared/limits.ts";
import { nowMs } from "#shared/now.ts";

/** The values one recorded failure carries. */
interface TokenFailureValues {
  hashedIp: string;
  lockDeadline: number;
  /** This request's tokens as a JSON array. */
  newTokens: string;
  now: number;
  tokenLimit: number;
  windowMs: number;
}

/** One statement tumbles the window, merges new tokens, and applies the
 * lockout inside the database. Two simultaneous failures can never lose each
 * other's tokens. Reaching the limit clears the stored set to "[]" (no
 * fingerprint kept while locked). While locked, both arms preserve the lock:
 * a straggling failure must not restart the count and drop it. */
const recordFailureStatement = (values: TokenFailureValues): SqlStatement => {
  const { lockDeadline, newTokens, now, tokenLimit } = values;
  const firstFull = wholeCondition(
    sql`json_array_length(${newTokens}) >= ${tokenLimit}`,
  );

  return insertInto(
    tables.token_attempts,
    {
      ip: values.hashedIp,
      lastAttempt: now,
      lockedUntil: valued(
        sql`CASE WHEN ${firstFull} THEN ${lockDeadline} ELSE NULL END`,
      ),
      recentTokens: when([[firstFull, "[]"]], newTokens),
      windowStart: now,
    },
    { onConflict: { on: ["ip"], set: laterFailure(values) } },
  ).returning("lockedUntil");
};

/** The changes to the stored row of an IP that failed before. */
const laterFailure =
  (values: TokenFailureValues) =>
  (row: Node<"token_attempts">): Changes<"token_attempts"> => {
    const { lockDeadline, newTokens, now, tokenLimit, windowMs } = values;
    const tumbled = lessThan(row.windowStart, now - windowMs);
    const liveTokens = when<string>([[tumbled, "[]"]], row.recentTokens);

    /** The live tokens and this request's tokens as one set (UNION removes
     * duplicates, so retries of a known token never grow the set). */
    const unionTokens = sql`(
    SELECT value FROM json_each(${liveTokens})
    UNION
    SELECT value FROM json_each(${newTokens})
  ) AS hashedToken`;

    const mergedFull = atLeast(
      valued<number>(sql`(SELECT count(*) FROM ${unionTokens})`),
      tokenLimit,
    );
    const mergedJson = valued<string>(
      sql`(SELECT json_group_array(hashedToken.value) FROM ${unionTokens})`,
    );
    const lockIsActive = greaterThan(row.lockedUntil, now);
    return {
      lastAttempt: now,
      lockedUntil: valued(
        sql`CASE WHEN ${lockIsActive} THEN ${row.lockedUntil} WHEN ${mergedFull} THEN ${lockDeadline} ELSE NULL END`,
      ),
      recentTokens: when<string>(
        [
          [lockIsActive, row.recentTokens],
          [mergedFull, "[]"],
        ],
        mergedJson,
      ),
      windowStart: when([[tumbled, now]], row.windowStart),
    };
  };

const recordFailure = makeAttemptRecorder(recordFailureStatement);

type StoredLockout = { lockedUntil: number | null };

/** The IP's token attempt state. `hasAttempts` is false when no row exists or
 *  an expired lockout cleanup removed it. */
export interface TokenAttemptState {
  hasAttempts: boolean;
  limited: boolean;
}

/**
 * Read whether IP is locked out and whether a token_attempts row remains.
 * Clears expired lockouts so the next attempt starts fresh.
 */
export const readTokenAttemptState = async (
  ip: string,
): Promise<TokenAttemptState> => {
  const hashedIp = await hmacHash(ip);
  const row = await queryOne<StoredLockout>(
    sql`SELECT locked_until AS lockedUntil FROM ${sqlName("token_attempts")} WHERE ip = ${hashedIp}`,
  );
  const limited = await lockoutActive(
    "token_attempts",
    hashedIp,
    row?.lockedUntil,
  );
  return {
    hasAttempts: row !== null && (row.lockedUntil === null || limited),
    limited,
  };
};

/**
 * Record one or more failed token lookups (404) for an IP.
 * Tracks DISTINCT hashed tokens within the current tumbling window. Locks out
 * when the count of distinct tokens reaches MAX_TOKEN_404S.
 * Returns true if the IP is now locked.
 */
export const recordTokenFailure = async (
  ip: string,
  tokens: string[],
): Promise<boolean> => {
  if (tokens.length === 0) return false;

  const hashedIp = await hmacHash(ip);
  const hashedTokens = await Promise.all(tokens.map((t) => hmacHash(t)));
  const current = nowMs();

  return recordFailure({
    hashedIp,
    lockDeadline: current + TOKEN_LOCKOUT_MS,
    newTokens: JSON.stringify([...new Set(hashedTokens)]),
    now: current,
    tokenLimit: MAX_TOKEN_404S,
    windowMs: TOKEN_WINDOW_MS,
  });
};

/**
 * Delete any token_attempts row for this IP.
 * Called on successful token lookups so users who mistyped a URL before
 * getting it right do not leave a fingerprint behind. Also used as a test
 * helper to reset state between tests.
 */
export const clearTokenAttempts: (ip: string) => Promise<void> =
  clearAttemptsFor("token_attempts");
