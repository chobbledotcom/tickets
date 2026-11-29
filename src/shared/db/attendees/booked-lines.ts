/** The listings that a list of attendees books. */

import { mapBookingRows } from "#db/logistics.ts";
import { rowsForIds } from "#db/rows-for-ids.ts";
import { sql } from "#db/sql.ts";

/** One booking line that books at least one ticket. A no-quantity line books
 * nothing, so it is not a booked line. */
export type BookedLine = {
  attendeeId: number;
  listingId: number;
};

/** Every booked line of the attendees, in one indexed read. */
export const getBookedLines = async (
  attendeeIds: readonly number[],
): Promise<BookedLine[]> =>
  mapBookingRows(
    await rowsForIds<{ attendee_id: number; listing_id: number }>(
      attendeeIds,
      (idSlots) =>
        sql`SELECT line.attendee_id, line.listing_id
           FROM listing_attendees AS line
          WHERE line.attendee_id IN (${idSlots}) AND line.quantity > 0`,
    ),
    () => ({}),
  );
