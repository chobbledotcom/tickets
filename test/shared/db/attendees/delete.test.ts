import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { deleteAttendee } from "#db/attendees/delete.ts";
import { getAttendeeOrNull } from "#db/attendees/queries.ts";
import { queryOne } from "#db/client.ts";
import {
  getListingWithCount,
  invalidateListingsCache,
} from "#db/listings/records.ts";
import { createSystemNote, getNoteRows } from "#db/notes/queries.ts";
import { attendeeNotes } from "#db/notes/target.ts";
import { reserveSession } from "#db/processed-payments.ts";
import { sql } from "#db/sql.ts";
import { takePooledSiteForBuyer } from "#features/built-sites/claims.ts";
import {
  getAssignableBuiltSites,
  insertBuiltSite,
} from "#features/built-sites/db.ts";
import { getAllModifiers } from "#features/modifiers/db.ts";
import { modifierUsedQuantities } from "#features/modifiers/usage-db.ts";
import { emptyBookingLine } from "#test-utils/attendees/helpers.ts";
import { insertCheckoutStage } from "#test-utils/checkout-stages.ts";
import { getTestPrivateKey } from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createPaidTestAttendee } from "#test-utils/db-helpers/attendee-payments.ts";
import { listingWithAttendee } from "#test-utils/db-helpers/listing-attendee.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { insertModifier, insertModifierUsage } from "#test-utils/modifiers.ts";
import {
  finalizeReservedPayment,
  getProcessedPayment,
  taggedPaymentReference,
} from "#test-utils/processed-payments.ts";
import { racedBy } from "#test-utils/record-queries.ts";
import { insertRefundConfirmationFixture } from "#test-utils/refund-confirmations.ts";

describeWithEnv("db > attendees > deleteAttendee", { db: true }, () => {
  /** A listing that thanks the buyer, with one attendee booked on it. */
  const thankedBooking = (name: string, email: string) =>
    listingWithAttendee(50, name, email, {
      thankYouUrl: "https://example.com",
    });

  it("removes attendee", async () => {
    const { attendee } = await thankedBooking("John Doe", "john@example.com");

    await deleteAttendee(attendee.id);

    const privateKey = await getTestPrivateKey();
    const fetched = await getAttendeeOrNull(attendee.id, privateKey);
    expect(fetched).toBeNull();
  });

  it("removes processed payment records", async () => {
    const { attendee } = await thankedBooking("Jane Doe", "jane@example.com");

    await reserveSession("sess_attendee_delete");
    await finalizeReservedPayment(
      "sess_attendee_delete",
      attendee.id,
      "tok-test",
      taggedPaymentReference("pi_attendee_delete"),
    );

    await deleteAttendee(attendee.id);

    const processed = await getProcessedPayment("sess_attendee_delete");
    expect(processed).toBeNull();
  });

  it("removes the attendee's checkout stage", async () => {
    const { attendee } = await listingWithAttendee(
      50,
      "Open Checkout",
      "open@example.com",
    );
    await insertCheckoutStage(attendee.id, "stage-attendee-delete");

    await deleteAttendee(attendee.id);

    const stage = await queryOne<{ count: number }>(
      sql`SELECT COUNT(*) AS count FROM checkout_stages WHERE attendee_id = ${attendee.id}`,
    );
    expect(stage?.count).toBe(0);
  });

  it("detaches a built site before removing its attendee", async () => {
    const { attendee, listing } = await listingWithAttendee(
      50,
      "Built Site Owner",
      "built-site-owner@example.com",
    );
    const site = await insertBuiltSite(
      "Attendee site",
      "attendee-site.example.test",
      "",
      "",
      true,
    );
    const pool = await getAssignableBuiltSites();
    await takePooledSiteForBuyer(pool, attendee.id, [listing.id], listing.id);

    await deleteAttendee(attendee.id);

    expect(
      await queryOne<{ assigned_attendee_id: number | null }>(
        sql`SELECT assigned_attendee_id FROM built_sites WHERE id = ${site.id}`,
      ),
    ).toEqual({ assigned_attendee_id: null });
  });

  it("releases listing aggregate totals by default", async () => {
    const listing = await createTestListing({ maxAttendees: 50 });
    const attendee = await createPaidTestAttendee(
      listing.id,
      "Release Me",
      "release@example.com",
      "pay_release",
      1200,
      3,
    );

    await deleteAttendee(attendee.id);

    const updated = await getListingWithCount(listing.id);
    expect(updated).toMatchObject({
      attendeeCount: 0,
      ticketsCount: 0,
    });
    // Income is the ledger projection: releasing the booking frees capacity but
    // does not reverse the recognised revenue (a hard delete posts no reversal).
    expect(updated!.income).toBe(1200);
  });

  it("can delete attendee without releasing listing aggregate totals", async () => {
    const listing = await createTestListing({ maxAttendees: 50 });
    const attendee = await createPaidTestAttendee(
      listing.id,
      "Keep Totals",
      "keep@example.com",
      "pay_keep",
      1200,
      3,
    );

    await deleteAttendee(attendee.id, { releaseBookings: false });

    const privateKey = await getTestPrivateKey();
    const fetched = await getAttendeeOrNull(attendee.id, privateKey);
    const updated = await getListingWithCount(listing.id);
    expect(fetched).toBeNull();
    expect(updated).toMatchObject({
      attendeeCount: 3,
      income: 1200,
      ticketsCount: 1,
    });
  });

  it("keeps the places only once when two deletes race to retain them", async () => {
    const { attendee, listing } = await thankedBooking(
      "Ada",
      "ada@example.com",
    );
    const keep = { releaseBookings: false };
    const results = await Promise.all([
      deleteAttendee(attendee.id, keep),
      deleteAttendee(attendee.id, keep),
    ]);

    expect(results).toEqual([true, false]);
    expect(await getListingWithCount(listing.id)).toMatchObject({
      attendeeCount: 1,
      ticketsCount: 1,
    });
  });

  it("does not restore places that an edit released before the delete took the lock", async () => {
    const { attendee, listing } = await thankedBooking(
      "Leo",
      "leo@example.com",
    );
    const deleted = await racedBy(
      () => emptyBookingLine(listing.id, attendee.id),
      () => deleteAttendee(attendee.id, { releaseBookings: false }),
    );

    expect(deleted).toBe(true);
    expect(await getListingWithCount(listing.id)).toMatchObject({
      attendeeCount: 0,
      ticketsCount: 0,
    });
  });

  it("deleting a quantity-0-only attendee without releasing does not inflate tickets_count", async () => {
    const { attendee, listing } = await listingWithAttendee(
      50,
      "Ghost Line",
      "ghost@example.com",
    );
    // Turn the single line into a no-quantity sentinel: the UPDATE trigger drops
    // tickets_count to 0. The hold-delete restore must add 0 back (SUM(CASE …)),
    // not 1 (a plain COUNT(*) would permanently inflate tickets_count).
    await emptyBookingLine(listing.id, attendee.id);
    // The raw UPDATE bypasses the wrapped client's cache invalidation.
    invalidateListingsCache();
    expect(await getListingWithCount(listing.id)).toMatchObject({
      attendeeCount: 0,
      ticketsCount: 0,
    });

    await deleteAttendee(attendee.id, { releaseBookings: false });

    expect(await getListingWithCount(listing.id)).toMatchObject({
      attendeeCount: 0,
      income: 0,
      ticketsCount: 0,
    });
  });

  it("keeps modifier usage rows and totals after attendee deletion", async () => {
    const { attendee } = await thankedBooking(
      "Modifier User",
      "modifier@example.com",
    );
    const modifier = await insertModifier({
      stock: null,
    });

    await insertModifierUsage(modifier.id, attendee.id, 3, 1500);
    const before = await queryOne<{ n: number }>(
      sql`SELECT COUNT(*) AS n FROM modifier_usages WHERE attendee_id = ${attendee.id}`,
    );
    expect(before?.n).toBe(1);

    await deleteAttendee(attendee.id);

    const after = await queryOne<{ n: number }>(
      sql`SELECT COUNT(*) AS n FROM modifier_usages WHERE attendee_id = ${attendee.id}`,
    );
    expect(after?.n).toBe(1);
    expect(await modifierUsedQuantities([modifier.id])).toEqual(
      new Map([[modifier.id, 3]]),
    );
    // The count aggregates (trigger-maintained) survive the attendee deletion.
    // total_revenue projects from the ledger, and the fixture posts no
    // modifier legs, so it reads 0.
    const reread = (await getAllModifiers()).find((m) => m.id === modifier.id);
    expect(reread).toMatchObject({
      totalRevenue: 0,
      totalUses: 3,
      usageCount: 1,
    });
  });

  it("removes the attendee's system notes", async () => {
    const { attendee } = await thankedBooking(
      "Noted Attendee",
      "noted@example.com",
    );
    await createSystemNote(
      attendeeNotes(attendee.id),
      "a note that should be purged",
    );
    expect(await getNoteRows("attendee", [attendee.id])).toHaveLength(1);

    await deleteAttendee(attendee.id);

    expect(await getNoteRows("attendee", [attendee.id])).toEqual([]);
  });

  it("removes the attendee's refund confirmations", async () => {
    const { attendee } = await listingWithAttendee(
      50,
      "Confirmed Attendee",
      "confirmed@example.com",
    );
    const confirmation = await insertRefundConfirmationFixture(attendee.id);

    await deleteAttendee(attendee.id);

    const remaining = await queryOne<{ count: number }>(
      sql`SELECT COUNT(*) AS count
         FROM refund_confirmations AS confirmation
        WHERE confirmation.attendee_id = ${attendee.id}`,
    );
    expect(remaining?.count).toBe(0);
    const remainingReferences = await queryOne<{ count: number }>(
      sql`SELECT COUNT(*) AS count
         FROM refund_confirmation_references AS reference
        WHERE reference.confirmation_identity = ${confirmation.identity}`,
    );
    expect(remainingReferences?.count).toBe(0);
  });

  it("succeeds when the attendee has no modifier usage", async () => {
    const { attendee } = await thankedBooking(
      "No Modifier",
      "none@example.com",
    );

    expect(await deleteAttendee(attendee.id)).toBe(true);
    expect(await deleteAttendee(attendee.id)).toBe(false);

    const privateKey = await getTestPrivateKey();
    const fetched = await getAttendeeOrNull(attendee.id, privateKey);
    expect(fetched).toBeNull();
  });
});
