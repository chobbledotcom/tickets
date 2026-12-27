/**
 * Shared helpers for the renewal feature used by admin templates and routes.
 */

import type { BuiltSite } from "#features/built-sites/types.ts";
import { nowMs } from "#shared/now.ts";
import { DAY_MS } from "#shared/time-constants.ts";

/** Is a built site provisioned for renewals? (has a renewal token index) */
export const isProvisioned = (site: BuiltSite): boolean =>
  site.renewalTokenIndex !== null && site.renewalTokenIndex !== "";

/** A reserved token whose renewal-URL push never confirmed. The site holds
 * no working renewal link and no deadline yet, so provisioning must be
 * retried, not assumed done. An empty read-only deadline is the marker —
 * the reservation writes the token pair before the push. */
export const isReservedRenewal = (site: BuiltSite): boolean =>
  isProvisioned(site) && site.readOnlyFrom === "";

/** Format a read_only_from ISO string for display in the admin UI */
export const formatDeadlineLabel = (iso: string, now = nowMs()): string => {
  if (!iso) return "never";
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return "never";
  const diffMs = parsed - now;
  const diffDays = Math.round(Math.abs(diffMs) / DAY_MS);
  if (diffDays === 0) return "today";
  if (diffMs < 0) return `expired ${diffDays} day(s) ago`;
  return `in ${diffDays} day(s)`;
};
