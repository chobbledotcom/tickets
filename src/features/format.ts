/**
 * Formatting utilities for dates, errors, and display text
 */

import { nowMs } from "#shared/now.ts";
import {
  publicPageNow,
  reachedPublicPageCutoff,
} from "#shared/public-page-deadline.ts";

/** Registration stays open through the stored millisecond. */
export const isRegistrationClosed = (listing: {
  closesAt: string | null;
}): boolean =>
  listing.closesAt !== null &&
  reachedPublicPageCutoff(publicPageNow(), Date.parse(listing.closesAt) + 1);

/** Format a countdown to a future closing date, for example "3 days and 5 hours" */
export const formatCountdown = (closesAt: string): string => {
  const diffMs = new Date(closesAt).getTime() - nowMs();
  if (diffMs <= 0) return "closed";
  const totalHours = Math.floor(diffMs / (1000 * 60 * 60));
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  const pl = (n: number, unit: string) => `${n} ${unit}${n !== 1 ? "s" : ""}`;
  if (days > 0 && hours > 0) {
    return `${pl(days, "day")} and ${pl(hours, "hour")} from now`;
  }
  if (days > 0) return `${pl(days, "day")} from now`;
  if (hours > 0) return `${pl(hours, "hour")} from now`;
  return `${pl(
    Math.max(1, Math.floor(diffMs / (1000 * 60))),
    "minute",
  )} from now`;
};
