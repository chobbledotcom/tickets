/** Service events share capacity with bookings but keep their own lifetime. */
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { SERVICING_KIND } from "#db/attendees/kind.ts";
import { servicingStateRevision } from "#db/attendees/servicing-rules.ts";
import { deleteListing } from "#db/listings/delete.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { getAttendeesRaw } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import {
  createRealAttendee,
  createServicingHold,
  deleteServicingEvent,
  expectRejects,
  getServicingEvent,
  kindOf,
  servicingRowsForListing,
  updateServicingEvent,
} from "#test-utils/servicing.ts";

describeWithEnv(
  "servicing edge cases — lifecycle & concurrency",
  { db: true },
  () => {
    it("two concurrent servicing creates against the same day serialize on the capacity guard", async () => {
      // Cap 5; two operators each request qty 3 on the same date. The atomic
      // INSERT…WHERE guard must refuse the second (3 + 3 = 6 > 5), so only one
      // hold lands. A non-atomic guard would let both through (6 held).
      const listing = await createDailyTestListing({
        maxAttendees: 5,
        name: "L",
      });
      const [a, b] = await Promise.allSettled([
        createServicingHold({
          date: "2026-07-01",
          listing: { maxAttendees: 5, name: "L" },
          quantity: 3,
        }),
        createServicingHold({
          date: "2026-07-01",
          listing: { maxAttendees: 5, name: "L" },
          quantity: 3,
        }),
      ]);
      const outcomes = [a, b];
      expect(outcomes.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(
        outcomes.find((r) => r.status === "rejected")?.reason,
      ).toMatchObject({
        message: "Not enough spots available for: L",
        name: "ServicingInputError",
      });
      expect(await servicingRowsForListing(listing.id)).toMatchObject([
        { quantity: 3 },
      ]);
    });

    it("editing a servicing event that was concurrently deleted rejects without re-creating it", async () => {
      const { event, listing } = await createServicingHold();
      await deleteServicingEvent(event.id);
      // The edit core must find the row gone and reject — never re-insert.
      await expect(
        updateServicingEvent(event.id, {
          bookings: [{ listingId: listing.id, quantity: 5 }],
          name: "Edited After Delete",
        }),
      ).rejects.toMatchObject({ name: "ServicingNotFoundError" });
      expect(await kindOf(event.id)).toBeNull();
    });

    it("a servicing create against a just-deactivated listing is rejected (no partial save)", async () => {
      // The operator deactivates the listing between form render and submit.
      // A servicing create must not land on an inactive listing — it would
      // book a hold the public can't see and the operator can't sell against.
      const listing = await createTestListing({ maxAttendees: 10, name: "L" });
      const { deactivateTestListing } = await import(
        "#test-utils/db-helpers/listings.ts"
      );
      await deactivateTestListing(listing.id);
      await expectRejects(createServicingHold({ listing: { name: "L" } }));
    });

    it("deleting a listing releases the hold but keeps the service event", async () => {
      const listing = await createTestListing({
        maxAttendees: 10,
        name: "Doomed",
      });
      const { id } = await createServicingHold({ listing: { name: "Doomed" } });
      await deleteListing(listing.id);
      expect((await getServicingEvent(id))?.bookings).toEqual([]);
      expect(await kindOf(id)).toBe(SERVICING_KIND);
      expect(await servicingRowsForListing(listing.id)).toHaveLength(0);
    });

    it("duplicate while deleting: the delete wins, the duplicate rejects cleanly", async () => {
      const { event } = await createServicingHold();
      // Race a duplicate against a delete. The delete must win (the original
      // is gone), and the duplicate must reject rather than produce a phantom.
      await deleteServicingEvent(event.id);
      const { duplicateServicingEvent } = await import(
        "#db/attendees/servicing.ts"
      );
      await expect(duplicateServicingEvent(event.id)).rejects.toMatchObject({
        name: "ServicingNotFoundError",
      });
    });

    it("refuses to release a hold if only its parent or package changed", async () => {
      const { event, id } = await createServicingHold();
      for (const path of [{ parentListingId: 2 }, { packageGroupId: 3 }]) {
        const revision = servicingStateRevision({
          ...event,
          bookings: event.bookings.map((booking) => ({ ...booking, ...path })),
        });
        await expect(
          updateServicingEvent(id, { bookings: [], name: "Release" }, revision),
        ).rejects.toMatchObject({
          current: event,
          name: "StaleServicingEditError",
        });
      }
      expect(await getServicingEvent(id)).toEqual(event);
    });

    it("concurrent edits without a revision leave the name and hold of one writer", async () => {
      const { event, listing } = await createServicingHold();
      const edits = [
        { name: "Edit A", quantity: 2 },
        { name: "Edit B", quantity: 3 },
      ];
      const outcomes = await Promise.allSettled(
        edits.map(({ name, quantity }) =>
          updateServicingEvent(event.id, {
            bookings: [{ listingId: listing.id, quantity }],
            name,
          }),
        ),
      );
      expect(outcomes.map((result) => result.status)).toContain("fulfilled");
      for (const outcome of outcomes) {
        if (outcome.status === "rejected") {
          expect(outcome.reason).toMatchObject({
            name: "StaleServicingEditError",
          });
        }
      }
      const saved = await getServicingEvent(event.id);
      expect(saved?.bookings).toHaveLength(1);
      expect(edits).toContainEqual({
        name: saved?.name,
        quantity: saved?.bookings[0]?.quantity,
      });
    });

    it("a real attendee booked on a listing alongside a servicing hold is unaffected by the hold's edit", async () => {
      // Cross-kind isolation: editing the servicing hold must not touch the
      // real attendee's booking on the same listing.
      const listing = await createTestListing({ maxAttendees: 10, name: "L" });
      const { attendee: real } = await createRealAttendee(
        "Real",
        "real@example.com",
        {
          name: "L",
        },
      );
      const { event } = await createServicingHold({ listing: { name: "L" } });
      await updateServicingEvent(event.id, {
        bookings: [{ listingId: listing.id, quantity: 5 }],
        name: "Bigger Hold",
      });
      // The real attendee's row is untouched.
      const realRow = (await getAttendeesRaw(listing.id)).find(
        (a) => a.id === real.id,
      );
      expect(realRow!.quantity).toBe(1);
    });
  },
);

// Local helper to avoid importing createDailyTestListing separately — mirrors
// the existing test-utils export so the test body reads cleanly.
const createDailyTestListing = async (
  overrides: Parameters<typeof createTestListing>[0] = {},
) => {
  const { createDailyTestListing: daily } = await import(
    "#test-utils/db-helpers/listings.ts"
  );
  return daily({ maxAttendees: 5, name: "L", ...overrides });
};
