/**
 * Epoch-time helpers that read the wall clock and return fresh values on every
 * call. Bunny Edge gives each request a fresh isolate, but Deno.serve and tests
 * share one process across many requests, so a module-level constant goes stale.
 */

/** Current time as a Date. */
export const now = (): Date => new Date();

/** Full ISO-8601 timestamp for created/logged_at fields. */
export const nowIso = (): string => new Date().toISOString();

/** Epoch milliseconds for numeric comparisons. */
export const nowMs = (): number => Date.now();

/** ISO timestamp `durationMs` from the current time — negative before, positive
 * after. */
const isoOffset = (durationMs: number): string =>
  new Date(nowMs() + durationMs).toISOString();

/** ISO timestamp a fixed duration before the current time. */
export const isoBefore = (durationMs: number): string => isoOffset(-durationMs);

/** ISO timestamp a fixed duration after the current time — for a column that
 * says when to do something next, rather than when something happened. */
export const isoAfter = (durationMs: number): string => isoOffset(durationMs);

/** Current time in whole epoch seconds — the unit signed-token expiry uses. */
export const nowSeconds = (): number => Math.floor(nowMs() / 1000);

/**
 * Epoch seconds `maxAgeSeconds` from now — the expiry (`e`) that signed tokens
 * carry, kept in one place so every builder computes it the same way.
 */
export const expiresIn = (maxAgeSeconds: number): number =>
  nowSeconds() + maxAgeSeconds;

/** Resolve after `ms` milliseconds — for retry backoff and similar waits. */
export const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));
