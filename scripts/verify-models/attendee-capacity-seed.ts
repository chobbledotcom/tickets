/** The seeded in-memory copy of one scenario's slots: the production schema
 *  and triggers, the scenario's listings, and the attendee's existing rows.
 *  Every production statement the fact generator runs lands on this copy, so
 *  a fact is the real write's outcome and never a stored copy of a verdict. */

import type { Client } from "@libsql/client";
import type {
  DesiredListingLine,
  ListingAttendeeRow,
} from "#db/attendee-types.ts";
import { lineKeyFromBooking } from "#db/attendees/atomic-update.ts";
import type { StoredBooking } from "#db/attendees/booking-review.ts";
import { TRIGGERS } from "#db/migrations/schema/triggers.ts";
import { sql } from "#db/sql.ts";
import type { StatementClient } from "#db/statement-client.ts";
import type { BatchFact } from "#scripts/verify-models/attendee-capacity-facts.ts";
import { schemaClientWith } from "#scripts/verify-models/schema-client.ts";
import { requireValue } from "#shared/required-value.ts";

/** The two representative slots and their fixed listing ids. */
export const SLOT_IDS = { one: 1, two: 2 } as const;
export type SlotName = keyof typeof SLOT_IDS;

/** The attendee every scenario edits. */
export const ATTENDEE_ID = 7;

/** One scenario: the slots' caps, active flags, and current demand; the
 *  attendee's existing lines; and the desired final line set. */
export type Scenario = {
  active: Record<SlotName, boolean>;
  booked: Record<SlotName, number>;
  caps: Record<SlotName, number>;
  desired: DesiredListingLine[];
  existing: DesiredListingLine[];
  tag: string;
};

/** The summed quantity of the lines on one slot. */
export const quantityOn = (
  lines: readonly DesiredListingLine[],
  slot: SlotName,
): number =>
  lines
    .filter((row) => row.listingId === SLOT_IDS[slot])
    .reduce((total, row) => total + row.quantity, 0);

/** The stored row one existing line names: the line's slot identity and
 *  quantity, with the row's other columns at their stored defaults. The
 *  scenarios are dateless, so the row's stored range is null. */
export const bookingRow = (line: DesiredListingLine): ListingAttendeeRow => ({
  attachment_downloads: 0,
  checked_in: 0,
  end_at: null,
  ledger_event_group: "",
  listing_id: line.listingId,
  order_token: "",
  package_group_id: line.packageGroupId ?? 0,
  parent_listing_id: line.parentListingId ?? 0,
  price_paid: 0,
  quantity: line.quantity,
  recurring_interval: "",
  recurring_price: 0,
  recurring_tax: 0,
  refunded: 0,
  start_at: null,
  subscription_id: "",
  subscription_status: "",
});

/** The existing rows keyed the way production keys them. */
export const existingKeyMap = (
  scenario: Scenario,
): ReadonlyMap<string, StoredBooking> =>
  new Map(
    scenario.existing.map((row, index) => {
      const booking = { ...bookingRow(row), id: index + 1 };
      return [lineKeyFromBooking(booking), booking] as const;
    }),
  );

/** One seeded in-memory copy of a scenario's slots. The group tables stay
 *  empty, so the group clause never refuses. The listings' booked total is
 *  seeded without the attendee's own hold, and the aggregates trigger raises
 *  it as the existing rows land. */
export const seedSlots = async (
  client: Pick<StatementClient, "execute">,
  scenario: Scenario,
): Promise<void> => {
  for (const slot of ["one", "two"] as const) {
    await client.execute(sql`INSERT INTO listings (id, max_attendees, booked_quantity, active, created)
            VALUES (${SLOT_IDS[slot]}, ${scenario.caps[slot]}, ${scenario.booked[slot] - quantityOn(scenario.existing, slot)}, ${scenario.active[slot] ? 1 : 0}, '2026-01-01T00:00:00.000Z')`);
    for (const [index, row] of scenario.existing.entries()) {
      if (row.listingId !== SLOT_IDS[slot]) continue;
      await client.execute(sql`INSERT INTO listing_attendees
              (id, listing_id, attendee_id, quantity, package_group_id)
              VALUES (${index + 1}, ${SLOT_IDS[slot]}, ${ATTENDEE_ID}, ${row.quantity}, ${row.packageGroupId ?? 0})`);
    }
  }
};

export const seededClient = async (scenario: Scenario): Promise<Client> => {
  const client = await schemaClientWith(TRIGGERS.map((trigger) => trigger.sql));
  await seedSlots(client, scenario);
  return client;
};

export type StoredTotals = {
  lineCount: number;
  slot1Total: number;
  slot2Total: number;
};

/** A single row reports both trigger totals and the attendee's own row count. */
export const storedTotals = async (
  client: Pick<StatementClient, "execute">,
): Promise<StoredTotals> => {
  const { rows } =
    await client.execute(sql`SELECT (SELECT COUNT(*) FROM listing_attendees
                  WHERE attendee_id = ${ATTENDEE_ID}) AS lineCount,
                 (SELECT booked_quantity FROM listings WHERE id = ${SLOT_IDS.one}) AS slot1Total,
                 (SELECT booked_quantity FROM listings WHERE id = ${SLOT_IDS.two}) AS slot2Total`);
  const row = requireValue(rows[0], "The capacity read returned no totals.");
  return {
    lineCount: Number(row.lineCount),
    slot1Total: Number(requireValue(row.slot1Total, "Slot one is absent.")),
    slot2Total: Number(requireValue(row.slot2Total, "Slot two is absent.")),
  };
};

export const observedBatch = (
  batch: string,
  commits: boolean,
  before: StoredTotals,
  after: StoredTotals,
  service: boolean,
  preserveOnly: boolean,
): BatchFact => ({
  batch,
  commits,
  lineCountAfter: after.lineCount,
  lineCountBefore: before.lineCount,
  preserveOnly,
  service,
  slot1AfterTotal: after.slot1Total,
  slot1BeforeTotal: before.slot1Total,
  slot2AfterTotal: after.slot2Total,
  slot2BeforeTotal: before.slot2Total,
});
