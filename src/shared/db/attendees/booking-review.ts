// effects: pure
import type { ListingAttendeeRow } from "#db/attendee-types.ts";

/** The id survives a date change but not a delete and a new sale. */
export type StoredBooking = ListingAttendeeRow & { readonly id: number };
