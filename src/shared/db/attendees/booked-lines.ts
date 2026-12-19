import type { TicketPair } from "#booking/ticket-moves.ts";
import { peopleWithLinesOn } from "#db/attendees/queries.ts";
import { type RowsStatement, sql, typedSql } from "#db/sql.ts";

/** A roster shows one listing, but its warnings cover each buyer's whole order. */
export const rosterBookedLines = (listingId: number) =>
  typedSql<RowsStatement<TicketPair>>(
    sql`SELECT line.attendee_id AS attendeeId, line.listing_id AS listingId
        FROM listing_attendees AS line
        WHERE line.attendee_id IN (
          SELECT pageAttendee.id FROM ${peopleWithLinesOn([listingId])}
        ) AND line.quantity > 0`,
  );
