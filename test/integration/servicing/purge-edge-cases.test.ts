/**
 * Servicing edge cases — orphan-purge exclusion.
 *
 * Servicing events (`kind = 'servicing'`) are never treated as purgeable
 * customer orphans even when they hold no listing bookings (either created
 * unlinked for general business costs, or left unlinked after a listing is
 * deleted). Customer orphans (`kind = 'attendee'`) continue to be purged.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getDb } from "#db/client.ts";
import { createSystemNote, getNoteRows } from "#db/notes/queries.ts";
import { attendeeNotes } from "#db/notes/target.ts";
import {
  purgeableOrphanCountPart,
  purgeOrphanedAttendees,
} from "#db/orphan-attendees.ts";
import { sql } from "#db/sql.ts";
import { nowIso } from "#shared/now.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { attendeeExists } from "#test-utils/db-helpers/attendees.ts";
import { dropAttendeeBookings } from "#test-utils/db-helpers/booking-shapes.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { readTestPart } from "#test-utils/record-queries.ts";
import {
  childRowCount,
  createServicingHold,
  daysAgoIso,
  orphanServicingEvent,
  recordServiceCost,
} from "#test-utils/servicing.ts";

/** How many notes this attendee has. */
const noteCount = async (attendeeId: number): Promise<number> =>
  (await getNoteRows("attendee", [attendeeId])).length;

describeWithEnv("servicing edge cases — purge", { db: true }, () => {
  it("servicing events survive orphan purge regardless of age", async () => {
    const cutoff = nowIso();
    const { id: oldId } = await createServicingHold();
    await orphanServicingEvent(oldId, 30);
    const { id: edgeId } = await createServicingHold();
    await dropAttendeeBookings(edgeId);
    await getDb().execute(
      sql`UPDATE attendees SET created = ${cutoff} WHERE id = ${edgeId}`,
    );
    expect(await readTestPart(purgeableOrphanCountPart(cutoff))).toBe(0);
    expect(await purgeOrphanedAttendees(cutoff)).toBe(0);
    expect(await attendeeExists(oldId)).toBe(true);
    expect(await attendeeExists(edgeId)).toBe(true);
  });

  it("an unlinked servicing event keeps its attendee_answers during orphan purge", async () => {
    const { id } = await createServicingHold();
    await orphanServicingEvent(id);
    await getDb().execute(
      sql`INSERT INTO attendee_answers (attendee_id, question_id, answer_id) VALUES (${id}, ${1}, ${1})`,
    );
    expect(await childRowCount("attendee_answers", id)).toBe(1);
    await purgeOrphanedAttendees(nowIso());
    expect(await childRowCount("attendee_answers", id)).toBe(1);
  });

  it("an unlinked servicing event keeps its system_notes during orphan purge", async () => {
    const { id } = await createServicingHold();
    await orphanServicingEvent(id);
    await createSystemNote(attendeeNotes(id), "stays with servicing event");
    expect(await noteCount(id)).toBe(1);
    await purgeOrphanedAttendees(nowIso());
    expect(await noteCount(id)).toBe(1);
  });

  it("the purge sweeps customer orphans while preserving unlinked servicing events", async () => {
    const { id: servicingId } = await createServicingHold();
    await orphanServicingEvent(servicingId);
    const { createRealAttendee } = await import("#test-utils/servicing.ts");
    const { attendee: real } = await createRealAttendee();
    await dropAttendeeBookings(real.id);
    await getDb().execute(
      sql`UPDATE attendees SET created = ${daysAgoIso(30)} WHERE id = ${real.id}`,
    );
    expect(await readTestPart(purgeableOrphanCountPart(nowIso()))).toBe(1);
    expect(await purgeOrphanedAttendees(nowIso())).toBe(1);
    expect(await attendeeExists(servicingId)).toBe(true);
    expect(await attendeeExists(real.id)).toBe(false);
  });

  it("a cost-bearing unlinked servicing event and its cost legs survive orphan purge", async () => {
    const { id, listing } = await createServicingHold();
    await recordServiceCost({
      amount: 9000,
      listingId: listing.id,
      memo: "Boiler part",
      occurredAt: "2026-07-01T00:00:00.000Z",
      servicingId: id,
    });
    const { allTransfers } = await import("#accounting/queries.ts");
    const legsBefore = (await allTransfers()).filter(
      (t) => t.kind === "service_cost",
    );
    expect(legsBefore.length).toBe(1);
    await orphanServicingEvent(id);
    await purgeOrphanedAttendees(nowIso());
    expect(await attendeeExists(id)).toBe(true);
    const legsAfter = (await allTransfers()).filter(
      (t) => t.kind === "service_cost",
    );
    expect(legsAfter.length).toBe(1);
    expect(legsAfter[0]!.amount).toBe(9000);
  });

  it("deactivating a listing does NOT orphan its servicing event", async () => {
    const listing = await createTestListing({ maxAttendees: 10, name: "L" });
    const { id } = await createServicingHold({ listing: { name: "L" } });
    const { deactivateTestListing } = await import(
      "#test-utils/db-helpers/listings.ts"
    );
    await deactivateTestListing(listing.id);
    expect(await attendeeExists(id)).toBe(true);
    expect(await childRowCount("listing_attendees", id)).toBe(1);
    expect(await readTestPart(purgeableOrphanCountPart(nowIso()))).toBe(0);
  });
});
