/**
 * Filling a listing with attendees quickly, for tests about paging and volume.
 */

import { getDb } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import { createTestAttendeeDirect } from "#test-utils/db-helpers/attendees.ts";

/** Copy one booked attendee and its lines once for each new ticket index. */
export const cloneTestBookings = async (
  attendeeId: number,
  indexes: readonly string[],
): Promise<number[]> => {
  const statements = indexes.flatMap((index) => [
    sql`INSERT INTO attendees (created, kind, checked_in, ticket_token_index, pii_blob, status_id)
        SELECT created, kind, checked_in, ${index}, pii_blob, status_id
          FROM attendees WHERE id = ${attendeeId}`,
    sql`INSERT INTO listing_attendees (listing_id, attendee_id, start_at, end_at, quantity, checked_in)
        SELECT listing_id, last_insert_rowid(), start_at, end_at, quantity, checked_in
          FROM listing_attendees WHERE attendee_id = ${attendeeId}`,
  ]);
  const results = await getDb().batch(statements, "write");
  return indexes.map((_, index) => Number(results[2 * index]!.lastInsertRowid));
};

/**
 * Register `count` throwaway attendees on the listing. One is booked through
 * the real production path; the rest are copies of that row (same encrypted
 * PII, fresh unique token index), inserted in a single batch — page-filling
 * needs volume, not a hundred full bookings.
 *
 * Copies get higher AUTOINCREMENT ids than every earlier row, so newest-first
 * (id-ordered) paging sees them exactly like real bookings made after an
 * earlier fixture attendee.
 */
export const seedFillerAttendees = async (
  listingId: number,
  count: number,
): Promise<void> => {
  const { attendee } = await createTestAttendeeDirect(
    listingId,
    "Filler",
    "filler@example.com",
  );
  const indexes = Array.from(
    { length: count - 1 },
    (_, index) => `filler-token-${attendee.id}-${index}`,
  );
  await cloneTestBookings(attendee.id, indexes);
};
