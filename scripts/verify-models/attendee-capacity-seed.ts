/** Shared database fixture for ticket and service event edits. */
import { ATTENDEE_KIND, SERVICING_KIND } from "#db/attendees/kind.ts";
import { executeBatch, queryAll } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import { MODEL_TIME } from "#scripts/verify-models/subscriptions/environment.ts";

export const ATTENDEE_ID = 7;

export type Hold = {
  listingId: number;
  packageGroupId: number;
  quantity: number;
};

/** Let the real triggers count the other ticket too. */
export const takePlaces = (quantity: number) =>
  executeBatch([
    sql`INSERT INTO attendees (id, created) VALUES (8, ${MODEL_TIME})`,
    sql`INSERT INTO listing_attendees (listing_id, attendee_id, quantity)
        VALUES (1, 8, ${quantity})`,
  ]);

export const seedSlots = (
  existing: readonly Hold[],
  service: boolean,
  inactive = false,
) =>
  executeBatch([
    sql`INSERT INTO attendees (id, created, kind, service_date)
        VALUES (${ATTENDEE_ID}, ${MODEL_TIME}, ${service ? SERVICING_KIND : ATTENDEE_KIND}, ${service ? "2026-04-01" : null})`,
    sql`INSERT INTO listings (id, max_attendees, active, created)
        VALUES (1, 3, ${inactive ? 0 : 1}, ${MODEL_TIME}), (2, 2, 1, ${MODEL_TIME})`,
    ...existing.map(
      (row) => sql`INSERT INTO listing_attendees
          (listing_id, attendee_id, quantity, package_group_id)
          VALUES (${row.listingId}, ${ATTENDEE_ID}, ${row.quantity}, ${row.packageGroupId})`,
    ),
  ]);

/** Keep every row, even when two package paths use the same listing. */
export const storedCapacity = async () => ({
  listings: await queryAll<{ id: number; places: number; tickets: number }>(
    sql`SELECT id, booked_quantity AS places, tickets_count AS tickets
        FROM listings ORDER BY id`,
  ),
  rows: await queryAll<Hold & { attendeeId: number; id: number }>(
    sql`SELECT id, attendee_id AS attendeeId, listing_id AS listingId,
               package_group_id AS packageGroupId, quantity
        FROM listing_attendees ORDER BY attendee_id, listing_id, package_group_id, id`,
  ),
});
