// effects: pure
/**
 * Aggregated statistics for attendees across listings.
 */

import type { ActiveListingStats } from "#db/attendee-types.ts";
import { filter, sumOf } from "#fp";
import type { ListingWithCount } from "#types";

/**
 * Get aggregated statistics for active listings.
 * All three values are summed from the precomputed aggregate columns on
 * ListingWithCount (trigger-maintained). Those columns are already in memory
 * from the caller's getAllListings() fetch. No additional DB query is needed.
 */
export const getActiveListingStats = (
  listings: ListingWithCount[],
): ActiveListingStats => {
  const active = filter((e: ListingWithCount) => e.active)(listings);
  if (active.length === 0) {
    return { attendees: 0, income: 0, tickets: 0 };
  }
  return {
    attendees: sumOf((e: ListingWithCount) => e.attendeeCount)(active),
    income: sumOf((e: ListingWithCount) => e.income)(active),
    tickets: sumOf((e: ListingWithCount) => e.ticketsCount)(active),
  };
};
