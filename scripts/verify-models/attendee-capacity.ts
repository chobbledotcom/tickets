/** Run the production ticket SQL on one isolated database per test. */
import type { DesiredListingLine } from "#db/attendee-types.ts";
import {
  buildAttendeeEditBatch,
  CAPACITY_GUARD,
  existingByKeyMap,
  lineStatementFor,
  loadExistingLines,
} from "#db/attendees/atomic-update.ts";
import { getSharedGroupCapacities } from "#db/attendees/capacity/groups.ts";
import { bookingGuardIndex } from "#db/attendees/create-batch.ts";
import { desiredLines } from "#db/attendees/servicing-rules.ts";
import { executeBatch, getDb } from "#db/client.ts";
import { listingGroups } from "#db/groups/table.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { mapSequential } from "#fp";
import {
  ATTENDEE_ID,
  type Hold,
  seedSlots,
  storedCapacity,
  takePlaces,
} from "#scripts/verify-models/attendee-capacity-seed.ts";
import {
  outcomeOf,
  withSubscriptionDb,
} from "#scripts/verify-models/subscriptions/environment.ts";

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

const groupCapacity = async () => ({
  membership: await listingGroups.getIdsByKeys([1, 2]),
  ...(await getSharedGroupCapacities([
    { id: 1, listingType: "standard" },
    { id: 2, listingType: "standard" },
  ])),
});

/** A one-place group for listing 2 limits that line, not the shared pair. */
export const sharedPairEdit = (limit: number, other: number) =>
  withSubscriptionDb(async () => {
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
