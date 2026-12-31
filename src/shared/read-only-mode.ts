// effects: pure
/**
 * Read-only mode, site update lock, and pre-expiry warning checks.
 *
 * Reads `UPDATE_IN_PROGRESS`, `READ_ONLY_FROM`, `READ_ONLY_WARN_DAYS`, and
 * `RENEWAL_URL` from the environment and compares cutoffs against the wall
 * clock. Kept apart from `#shared/env.ts` so callers that only read an
 * environment variable take neither a clock nor a logger dependency.
 */

import { getEnv } from "#shared/env.ts";
import {
  publicPageNow,
  reachedPublicPageCutoff,
} from "#shared/public/page-deadline.ts";
import { requestSlot, storeSlot } from "#shared/request/context.ts";
import { DAY_MS, parseDateMs } from "#shared/time-constants.ts";

/** Parse positive integer warning days, or return defaultVal on bad input. */
export const parseWarnDays = (
  raw: string | undefined,
  defaultVal = 14,
): number => {
  if (!raw) return defaultVal;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) return defaultVal;
  return n;
};

const withCutoffMs =
  (cutoff: string) =>
  (predicate: (cutoffMs: number) => boolean): boolean => {
    const cutoffMs = parseDateMs(cutoff);
    return cutoffMs === null ? false : predicate(cutoffMs);
  };

/** Whether the cutoff blocks sales at the given time. */
export const isReadOnlyFromCutoff = (now: number, cutoff: string): boolean =>
  withCutoffMs(cutoff)((cutoffMs) => reachedPublicPageCutoff(now, cutoffMs));

/** Pure helper: is the current time within the warning window before cutoff? */
export const isInWarningWindow = (
  now: number,
  cutoff: string,
  warnDays: number,
): boolean =>
  withCutoffMs(cutoff)(
    (cutoffMs) => now >= cutoffMs - warnDays * DAY_MS && now < cutoffMs,
  );

export type SiteMode = "normal" | "read-only" | "updating";

const resolveSiteMode = (): SiteMode => {
  if (getEnv("UPDATE_IN_PROGRESS")) return "updating";
  const cutoff = getEnv("READ_ONLY_FROM");
  return cutoff && isReadOnlyFromCutoff(publicPageNow(), cutoff)
    ? "read-only"
    : "normal";
};

const modeSlot = storeSlot("siteMode", resolveSiteMode);

/** Keep the route and its controls in the same mode across a cutoff. */
export const siteMode = (): SiteMode =>
  requestSlot(modeSlot) ?? resolveSiteMode();

export const isUpdateInProgress = (): boolean => siteMode() === "updating";

/** Return an unparseable READ_ONLY_FROM value, or null when unset or valid. */
export const invalidReadOnlyCutoffOrNull = (): string | null => {
  const cutoff = getEnv("READ_ONLY_FROM");
  return cutoff && parseDateMs(cutoff) === null ? cutoff : null;
};

export const isReadOnly = (): boolean => siteMode() !== "normal";

/** Check if the site shows a pre-expiry warning banner. */
export const isReadOnlyWarning = (): boolean => {
  if (isReadOnly()) return false;
  const cutoff = getEnv("READ_ONLY_FROM");
  if (!cutoff) return false;
  const warnDays = parseWarnDays(getEnv("READ_ONLY_WARN_DAYS"));
  return isInWarningWindow(Date.now(), cutoff, warnDays);
};

/** Get the READ_ONLY_FROM cutoff ISO string, or null if not set. */
export const getReadOnlyCutoffIso = (): string | null => {
  const cutoff = getEnv("READ_ONLY_FROM");
  if (!cutoff) return null;
  return parseDateMs(cutoff) === null ? null : cutoff;
};

/** Get the RENEWAL_URL, or null if not set. */
export const getRenewalUrl = (): string | null => getEnv("RENEWAL_URL") ?? null;
