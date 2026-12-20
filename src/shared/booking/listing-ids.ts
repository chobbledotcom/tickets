// effects: pure
import { unique } from "#fp";

/** One listing can have several dates in the same order. */
export const uniqueListingIds = (lines: readonly { listingId: number }[]) =>
  unique(lines.map((line) => line.listingId));
