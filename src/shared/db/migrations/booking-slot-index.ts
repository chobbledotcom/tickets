import { sql, sqlName } from "#db/sql.ts";
import { requireValue } from "#shared/required-value.ts";
import { liveIndexRows } from "./live-schema.ts";
import { SCHEMA } from "./schema/index.ts";
import type { MigrationContext, SchemaRequirement } from "./types.ts";

/** The unique booking-slot index on `listing_attendees`. Widening it (adding
 * a column to its identity) means DROP plus recreate. `syncIndexes` never
 * alters a same-named index whose columns changed. A widening migration drops
 * the old index first and lets the (updated) SCHEMA recreate it. */
export const SLOT_INDEX = "idx_listing_attendees_listing_attendee_start";

/** The requirement an index-only widening migration declares and verifies. */
export const SLOT_INDEX_REQUIREMENT: SchemaRequirement = {
  indexes: [SLOT_INDEX],
};

/** Drop the booking-slot index and resync so the SCHEMA's current definition
 * (with any newly added identity column) is what exists afterwards. */
export const recreateSlotIndex = async ({
  getDb,
  syncIndexes,
}: Pick<MigrationContext, "getDb" | "syncIndexes">): Promise<void> => {
  await getDb().execute(sql`DROP INDEX IF EXISTS ${sqlName(SLOT_INDEX)}`);
  await syncIndexes();
};

/** The slot index's identity columns as the SCHEMA currently declares them.
 * This is the postcondition every widening migration must land. It reads from
 * the one declaration so this list can never drift from what `syncIndexes`
 * creates. */
export const slotIndexColumns = (): readonly string[] =>
  requireValue(
    SCHEMA.flatMap(([, table]) => table.indexes ?? []).find(
      (index) => index.name === SLOT_INDEX,
    ),
    `schema index ${SLOT_INDEX} is missing`,
  ).columns;

/** Verify the slot index exists AND its live definition carries every declared
 * identity column. Recreation happens under the index's old name. A bare
 * existence check cannot tell a landed widening from a stale pre-drop
 * definition that somehow survived (the snapshot-lag class the sync layer
 * documents). Read the live CREATE INDEX sql and demand every column. */
export const verifySlotIndex = async (): Promise<void> => {
  const [first] = await liveIndexRows(sql`name = ${SLOT_INDEX}`);
  const live = first !== undefined ? String(first.sql) : "";
  const missing = slotIndexColumns().filter((column) => !live.includes(column));
  if (missing.length > 0) {
    throw new Error(
      `Migration verification failed: index ${SLOT_INDEX} lacks ${missing.join(
        ", ",
      )} (live definition: ${live || "absent"})`,
    );
  }
};
