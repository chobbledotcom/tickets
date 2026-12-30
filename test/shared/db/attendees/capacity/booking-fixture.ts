/** Run the production ticket SQL on one isolated database per test. */
import type { DesiredListingLine } from "#db/attendee-types.ts";
import {
  buildAttendeeEditBatch,
  CAPACITY_GUARD,
  existingByKeyMap,
  lineStatementFor,
  loadExistingLines,
} from "#db/attendees/atomic-update.ts";
import {
  sharedGroupCapacitiesRowsPart,
  stockFromCapacityRows,
} from "#db/attendees/capacity/groups.ts";
import { bookingGuardIndex } from "#db/attendees/create-batch.ts";
import { ATTENDEE_KIND, SERVICING_KIND } from "#db/attendees/kind.ts";
import { executeBatch, getDb, queryAll } from "#db/client.ts";
import { listingGroups } from "#db/groups/table.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { desiredLines } from "#features/servicing/rules.ts";
import { mapSequential } from "#fp";
import {
  MODEL_TIME,
  outcomeOf,
  withModelDb,
} from "#scripts/verify-models/fixtures/db.ts";
import { readTestPart } from "#test-utils/record-queries.ts";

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

/** Roll back each standalone write so that all probes see the batch input. */
const affectedRows = async (statement: SqlStatement) => {
  const transaction = await getDb().transaction("write");
  try {
    return (await transaction.execute(statement)).rowsAffected;
  } finally {
    await transaction.rollback();
  }
};

export const customerEdit = async (bookings: Hold[]) => {
  const before = await storedCapacity();
  const existing = await loadExistingLines(ATTENDEE_ID);
  const desired = desiredLines({ bookings, name: "Ticket" }, existing);
  const held = existingByKeyMap(existing);
  const lines = await mapSequential(async (line: DesiredListingLine) => {
    const { guarded, statement } = lineStatementFor(
      line,
      ATTENDEE_ID,
      held,
      false,
    );
    return { affected: await affectedRows(statement), guarded, line };
  })(desired);
  const writes = buildAttendeeEditBatch(ATTENDEE_ID, desired, held, {
    allowOverbook: false,
    removedLineAnswers: "refuse",
  });
  const committed = await outcomeOf(async () => {
    await executeBatch(writes);
    return true;
  }, [[(error) => writes[bookingGuardIndex(error)] === CAPACITY_GUARD, false]]);
  return { after: await storedCapacity(), before, committed, lines };
};

const groupCapacity = async () => {
  const listings = [
    { id: 1, listingType: "standard" as const },
    { id: 2, listingType: "standard" as const },
  ];
  const membership = await listingGroups.getIdsByKeys([1, 2]);
  const rows = await readTestPart(sharedGroupCapacitiesRowsPart(listings));
  return {
    membership,
    ...stockFromCapacityRows(rows, listings, membership),
  };
};

/** A one-place group for listing 2 limits that line, not the shared pair. */
export const sharedPairEdit = (limit: number, other: number) =>
  withModelDb(async () => {
    await seedSlots([], false);
    await executeBatch([
      sql`INSERT INTO groups (id, slug, slug_index, name, max_attendees)
          VALUES (41, 'both', 'both', 'Both', ${limit}), (42, 'one', 'one', 'One', 1)`,
      sql`INSERT INTO group_listings (group_id, listing_id)
          VALUES (41, 1), (41, 2), (42, 2)`,
    ]);
    if (other > 0) await takePlaces(other);
    const before = await groupCapacity();
    const result = await customerEdit([
      { listingId: 2, packageGroupId: 0, quantity: 1 },
      { listingId: 1, packageGroupId: 0, quantity: 1 },
    ]);
    return { after: await groupCapacity(), before, result };
  });
