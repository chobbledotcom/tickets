/** The listings that a list of attendees books. */

import type { TicketPair } from "#booking/ticket-moves.ts";
import { mapBookingRows } from "#db/logistics.ts";
import { rowsForIds } from "#db/rows-for-ids.ts";
import { sql } from "#db/sql.ts";

/** Each line of the attendees that books at least one ticket, as its person
 * and listing, in one indexed read. A no-quantity line books nothing, so it is
 * left out. */
export const getBookedLines = async (
  attendeeIds: readonly number[],
): Promise<TicketPair[]> =>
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
