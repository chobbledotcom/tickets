// effects: pure
import type { ListingWithCount } from "#types";

/** The listing fields used by group-capacity lookups. */
export type ListingForGroupLookup = Pick<
  ListingWithCount,
  "id" | "listingType"
>;

/** A listing's identity, capacity, and current booked quantity. */
export type ListingCapacityRow = ListingForGroupLookup &
  Pick<ListingWithCount, "attendeeCount" | "maxAttendees">;
