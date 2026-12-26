/**
 * IP attempt rate limiting (shared `login_attempts` table).
 *
 * A per-IP attempt counter with optional lockout, used for login and other
 * abuse-prone entry points (for example, public booking). Each call site
 * namespaces its counters with a `prefix` so they never collide. A booking
 * flood cannot lock anyone out of logging in, and vice versa. Expired lockouts
 * are removed on the next check and by database pruning. Counter-only rows
 * carry a `last_attempt` stamp so pruning can remove stale ones.
 */

import { hmacHash } from "#crypto/hashing.ts";
import {
  clearAttemptsFor,
  isIpLockedOut,
  lockoutPart,
  makeAttemptRecorder,
} from "#db/attempt-lockout.ts";
import type { PagePart } from "#db/fill-together.ts";
import {
  atLeast,
  type Expr,
  literal,
  plus,
  valued,
} from "#db/select/expression.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { insertInto } from "#db/write.ts";
import { LOGIN_LOCKOUT_MS, MAX_LOGIN_ATTEMPTS } from "#shared/limits.ts";
import { nowMs } from "#shared/now.ts";

/** The lockout deadline once `attempts` reaches the limit, else no lockout. */
const lockAt = (
  attempts: Expr<number>,
  values: LoginAttemptValues,
): Expr<number | null> =>
  valued(
    sql`CASE WHEN ${atLeast(attempts, values.maxAttempts)} THEN ${values.lockDeadline} ELSE NULL END`,
  );

/** One statement counts the attempt and applies the lockout. The VALUES arm
 * covers an IP's first attempt, and the conflict arm covers later ones. Both
 * decide the lockout inside the database, so concurrent attempts each land as
 * their own increment instead of overwriting a shared read. */
const recordAttemptStatement = (values: LoginAttemptValues): SqlStatement =>
  insertInto(
    tables.login_attempts,
    {
      attempts: 1,
      ip: values.hashedIp,
      lastAttempt: values.now,
      lockedUntil: lockAt(literal(1), values),
    },
    {
      onConflict: {
        on: ["ip"],
        set: (row) => ({
          attempts: plus(row.attempts, 1),
          lastAttempt: values.now,
          lockedUntil: lockAt(plus(row.attempts, 1), values),
        }),
      },
    },
  ).returning("lockedUntil");

/** The values one recorded attempt carries. */
interface LoginAttemptValues {
  hashedIp: string;
  lockDeadline: number;
  maxAttempts: number;
  now: number;
}

const recordAttempt = makeAttemptRecorder(recordAttemptStatement);

const ipLockoutPart = async (
  ip: string,
  prefix: string,
): Promise<PagePart<boolean>> =>
  lockoutPart("login_attempts", await hmacHash(`${prefix}${ip}`));

/**
 * Check whether an IP (namespaced by `prefix`) is currently locked out.
 */
const isIpRateLimited = async (ip: string, prefix: string): Promise<boolean> =>
  isIpLockedOut("login_attempts", await hmacHash(`${prefix}${ip}`));

/**
 * Record one attempt for an IP (namespaced by `prefix`), locking it out for
 * `lockoutMs` once `maxAttempts` is reached. Returns true if now locked.
 */
const recordIpAttempt = async (
  ip: string,
  prefix: string,
  maxAttempts: number,
  lockoutMs: number,
): Promise<boolean> => {
  const hashedIp = await hmacHash(`${prefix}${ip}`);
  const current = nowMs();
  return recordAttempt({
    hashedIp,
    lockDeadline: current + lockoutMs,
    maxAttempts,
    now: current,
  });
};

/**
 * Build a namespaced per-IP limiter: sql`isLimited` checks the lockout,
 * `record` counts one attempt (locking out at `maxAttempts` for `lockoutMs`
 * and returning true once locked). Each caller picks its own `prefix` so
 * counters never collide across features.
 */
export const makeIpRateLimiter = (
  prefix: string,
  maxAttempts: number,
  lockoutMs: number,
): {
  isLimited: (ip: string) => Promise<boolean>;
  lockoutPart: (ip: string) => Promise<PagePart<boolean>>;
  record: (ip: string) => Promise<boolean>;
} => ({
  isLimited: (ip) => isIpRateLimited(ip, prefix),
  lockoutPart: (ip) => ipLockoutPart(ip, prefix),
  record: (ip) => recordIpAttempt(ip, prefix, maxAttempts, lockoutMs),
});

export const loginLimiter = makeIpRateLimiter(
  "",
  MAX_LOGIN_ATTEMPTS,
  LOGIN_LOCKOUT_MS,
);

/**
 * Clear login attempts for an IP on successful login. Clearing is login-only:
 * successful API-key, booking, and address requests must retain their counters.
 */
export const clearLoginAttempts: (ip: string) => Promise<void> =
  clearAttemptsFor("login_attempts");
