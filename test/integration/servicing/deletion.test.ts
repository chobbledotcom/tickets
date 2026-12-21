/**
 * Servicing §15 — deletion & orphan purge.
 *
 * Deleting a servicing event reuses `deleteAttendee` (it's an attendee row):
 * the attendee, its `listing_attendees`, and its `attendee_answers` are
 * cleared, and capacity is restored (§2). The orphan purge — which removes a
 * customer attendee whose only listing was deleted — never counts or deletes
 * servicing events (`kind = 'servicing'`), because unlinked servicing events
 * represent general business costs and must not be silently purged.
 */
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { SERVICING_KIND } from "#db/attendees/kind.ts";
import { getDb } from "#db/client.ts";
import {
  purgeableOrphanCountPart,
  purgeOrphanedAttendees,
} from "#db/orphan-attendees.ts";
import { sql } from "#db/sql.ts";
import { nowIso } from "#shared/now.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { attendeeExists } from "#test-utils/db-helpers/attendees.ts";
import { readTestPart } from "#test-utils/record-queries.ts";
import {
  childRowCount,
  createServicingHold,
  deleteServicingEvent,
  expectRejects,
  getServicingEvent,
  kindOf,
  orphanServicingEvent,
  recordServiceCost,
  servicingRowsForListing,
} from "#test-utils/servicing.ts";

describeWithEnv("servicing §15 — deletion & orphan purge", { db: true }, () => {
  it("deleting a servicing event removes it and its dependent rows", async () => {
    const { id, listing } = await createServicingHold({ quantity: 2 });
    expect(await childRowCount("listing_attendees", id)).toBe(1);
    await deleteServicingEvent(id);
    expect(await attendeeExists(id)).toBe(false);
    expect(await childRowCount("listing_attendees", id)).toBe(0);
    expect(await childRowCount("attendee_answers", id)).toBe(0);
    expect((await servicingRowsForListing(listing.id)).length).toBe(0);
  });

  it("orphan purge never counts or deletes a servicing event with no bookings", async () => {
    const { id } = await createServicingHold();
    await orphanServicingEvent(id);
    expect(await readTestPart(purgeableOrphanCountPart(nowIso()))).toBe(0);
    expect(await purgeOrphanedAttendees(nowIso())).toBe(0);
    expect(await attendeeExists(id)).toBe(true);
  });

  it("an unlinked servicing event can still be loaded after its bookings are dropped", async () => {
    const { id } = await createServicingHold();
    await orphanServicingEvent(id);
    const event = await getServicingEvent(id);
    expect(event?.id).toBe(id);
    expect(event?.bookings).toEqual([]);
  });

  it("a servicing event with no bookings keeps its kind and stays out of orphan counts", async () => {
    const { id } = await createServicingHold();
    await orphanServicingEvent(id);
    expect(await kindOf(id)).toBe(SERVICING_KIND);
    expect(await readTestPart(purgeableOrphanCountPart(nowIso()))).toBe(0);
  });

  it("deleting a servicing event also clears its service_costs rows", async () => {
    const { id, listing } = await createServicingHold({ quantity: 2 });
    await recordServiceCost({
      amount: 9000,
      listingId: listing.id,
      memo: "Boiler part",
      occurredAt: "2026-07-01T00:00:00.000Z",
      servicingId: id,
    });
    const before = await getDb().execute(
      sql`SELECT COUNT(*) AS n FROM service_costs WHERE servicing_attendee_id = ${id}`,
    );
    expect(Number(before.rows[0]!.n)).toBe(1);
    await deleteServicingEvent(id);
    const after = await getDb().execute(
      sql`SELECT COUNT(*) AS n FROM service_costs WHERE servicing_attendee_id = ${id}`,
    );
    expect(Number(after.rows[0]!.n)).toBe(0);
  });

  it("deleting a missing servicing event reports not found", async () => {
    await expectRejects(deleteServicingEvent(999_999), /not found/);
  });
});
