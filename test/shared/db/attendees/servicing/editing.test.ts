import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { ATTENDEE_KIND, SERVICING_KIND } from "#db/attendees/kind.ts";
import type { ServicingEvent } from "#db/attendees/servicing.ts";
import {
  bookingFromRow,
  desiredLines,
  StaleServicingEditError,
  servicingStateRevision,
} from "#db/attendees/servicing-rules.ts";
import { getDb } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import { makeCounter } from "#shared/counter.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withDbFault } from "#test-utils/db-fault.ts";
import {
  createDailyTestListing,
  deactivateTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { aroundDbRead } from "#test-utils/db-helpers/row-check.ts";
import { bookingRow } from "#test-utils/factories.ts";
import {
  createAnnualInspectionEvent,
  createDailyListingPair,
  createServicingHold,
  decryptFirstServicingAttendee,
  deleteServicingEvent,
  expectRejects,
  getServicingEvent,
  kindOf,
  renderAdminPage,
  servicingRowsForListing,
  tokenIndexOf,
  updateServicingEvent,
} from "#test-utils/servicing.ts";
import { adminFormPost } from "#test-utils/session.ts";
import type { Listing } from "#types";

/** Writes a ten-place daily listing and a hold on it for 2099-07-01 — the shape
 * the edit-page tests below need. */
async function createHeldListing(name: string, quantity: number) {
  const listing = await createDailyTestListing({ maxAttendees: 10, name });
  const { id } = await createServicingHold({
    date: "2099-07-01",
    listing: { maxAttendees: 10, name },
    quantity,
  });
  return { holdId: id, listing };
}

const readsServiceEvent = (text: string) =>
  text.includes("FROM attendees AS attendee LEFT JOIN listing_attendees") &&
  text.includes(`attendee.kind = '${SERVICING_KIND}'`);

const readsAtomicEditLines = (text: string) =>
  text.includes("FROM listing_attendees WHERE attendee_id") &&
  text.includes("ORDER BY start_at, listing_id");

describeWithEnv("servicing §4 — editing", { db: true }, () => {
  it("editing a servicing event preserves its token", async () => {
    const { event, listing } = await createServicingHold();
    const before = await tokenIndexOf(event.id);
    await updateServicingEvent(event.id, {
      bookings: [{ listingId: listing.id, quantity: 2 }],
      name: "Boiler Service +1",
    });
    expect(await tokenIndexOf(event.id)).toBe(before);
  });

  it("editing updates name and bookings (changed qty, removed listing)", async () => {
    const [a, b] = await createDailyListingPair("A", "B");
    const { createTestServicingEvent } = await import(
      "#test-utils/servicing.ts"
    );
    const event = await createTestServicingEvent({
      bookings: [
        { date: "2026-07-01", listingId: a.id, quantity: 1 },
        { date: "2026-07-01", listingId: b.id, quantity: 1 },
      ],
      name: "Annual Inspection",
    });
    await updateServicingEvent(event.id, {
      bookings: [{ date: "2026-07-01", listingId: a.id, quantity: 3 }],
      name: "Annual Inspection (revised)",
    });
    expect((await servicingRowsForListing(a.id))[0]!.quantity).toBe(3);
    expect((await servicingRowsForListing(b.id)).length).toBe(0);
    const decrypted = await decryptFirstServicingAttendee(a.id);
    expect(decrypted?.name).toBe("Annual Inspection (revised)");
  });

  it("editing cannot change kind or unhide the event", async () => {
    const { event, listing } = await createServicingHold();
    // A hostile edit tries to flip kind to 'attendee' and toggle hidden off.
    await updateServicingEvent(event.id, {
      bookings: [{ listingId: listing.id, quantity: 1 }],
      hidden: false,
      kind: ATTENDEE_KIND,
      name: "Boiler Service",
    } as never);
    expect(await kindOf(event.id)).toBe(SERVICING_KIND);
    const reloaded = await getServicingEvent(event.id);
    expect(reloaded?.id).toBe(event.id);
  });

  it("editing a missing servicing event reports not found", async () => {
    await expectRejects(
      updateServicingEvent(999_999, {
        bookings: [{ listingId: 1, quantity: 1 }],
        name: "Missing",
      }),
      /not found/,
    );
  });

  it("propagates a constraint failure on the first write when no revision guard was sent", async () => {
    const { event } = await createServicingHold();
    await expect(
      withDbFault(
        sql`CREATE TRIGGER reject_name BEFORE UPDATE OF pii_blob ON attendees
            BEGIN
              INSERT INTO listing_attendees (listing_id, attendee_id, quantity)
              VALUES (NULL, NEW.id, 1);
            END`,
        "reject_name",
        () => updateServicingEvent(event.id, { ...event, name: "Changed" }),
      ),
    ).rejects.toThrow(
      "NOT NULL constraint failed: listing_attendees.listing_id",
    );
    expect(await getServicingEvent(event.id)).toEqual(event);
  });

  it("editing onto a full date is rejected by the atomic capacity guard", async () => {
    const listing = await createDailyTestListing({
      maxAttendees: 1,
      name: "Tiny Room",
    });
    await createServicingHold({
      date: "2026-07-01",
      listing: { maxAttendees: 1, name: "Tiny Room" },
      name: "First Hold",
      quantity: 1,
    });
    const second = await createServicingHold({
      date: "2026-07-02",
      listing: { maxAttendees: 1, name: "Tiny Room" },
      name: "Second Hold",
      quantity: 1,
    });
    // The rejection must name the SPECIFIC listing that was full ("Tiny
    // Room"), not just surface the bare "capacity_exceeded" reason string —
    // this is exactly the /admin/servicing/:id edit flow.
    await expectRejects(
      updateServicingEvent(second.id, {
        bookings: [{ date: "2026-07-01", listingId: listing.id, quantity: 1 }],
        name: "Second Hold",
      }),
      /Tiny Room/,
    );
    expect(
      (await servicingRowsForListing(listing.id)).map((row) => row.date),
    ).toEqual(["2026-07-01", "2026-07-02"]);
  });
});

describeWithEnv(
  "servicing §4 — inactive/deleted held listings stay visible on the edit form",
  { db: true },
  () => {
    it("an inactive held listing still renders (with a marker) and is preserved on save", async () => {
      // The edit page used `activeListings` only, so a listing deactivated after
      // the hold was created vanished from the form — and saving the form then
      // silently dropped the hold. The edit page must include held listings
      // regardless of active state, mark them inactive, and preserve them.
      const { holdId, listing } = await createHeldListing("Boiler Room", 2);
      await deactivateTestListing(listing.id);

      const body = await renderAdminPage(`/admin/servicing/${holdId}`);
      expectIncludesAll(body, ["Boiler Room", "(inactive)"]);
      expect(body).toMatch(
        new RegExp(`name="quantity${listing.id}"[^>]*value="2"`),
      );

      // Saving the form (preserving the held quantity) must keep the hold — it
      // is not silently dropped because the listing is inactive.
      const before = await getServicingEvent(holdId);
      const { response } = await adminFormPost(`/admin/servicing/${holdId}`, {
        [`quantity${listing.id}`]: "2",
        dayCount: "1",
        name: "Boiler Service",
        servicingRevision: servicingStateRevision(before!),
        startDate: "2099-07-01",
      });
      expect(response.status).toBe(302);
      const after = await getServicingEvent(holdId);
      expect(
        after?.bookings.find((b) => b.listingId === listing.id)?.quantity,
      ).toBe(2);
    });

    for (const change of ["another tab", "a hold-only write"]) {
      it(`keeps the hold that ${change} changed after the first read`, async () => {
        const { event, listing } = await createServicingHold();
        const revision = servicingStateRevision(event);
        const reads = makeCounter();
        const winner = {
          bookings: [{ listingId: listing.id, quantity: 3 }],
          name: event.name,
        };
        using _overlap = aroundDbRead(
          (text) => readsServiceEvent(text) && reads.next() === 0,
          async (read) => {
            const snapshot = await read();
            if (change === "another tab") {
              await updateServicingEvent(event.id, winner, revision);
            } else {
              // The hold guard must work even if the PII and date do not change.
              await getDb().execute(
                sql`UPDATE listing_attendees SET quantity = 3 WHERE attendee_id = ${event.id}`,
              );
            }
            return snapshot;
          },
        );
        await expect(
          updateServicingEvent(
            event.id,
            { bookings: [], name: "Clear holds" },
            revision,
          ),
        ).rejects.toMatchObject({ current: winner });
        expect(await getServicingEvent(event.id)).toMatchObject(winner);
      });
    }

    it("serialises concurrent edits from the same revision inside the transaction guard", async () => {
      const { event, listing } = await createServicingHold({
        name: "Shared job",
        quantity: 1,
      });
      const initialRevision = servicingStateRevision(event);
      const reads = makeCounter(1);
      const bothRead = Promise.withResolvers<void>();
      using _overlap = aroundDbRead(readsAtomicEditLines, async (read) => {
        const result = await read();
        if (reads.next() === 2) bothRead.resolve();
        await bothRead.promise;
        return result;
      });
      const results = await Promise.allSettled([
        updateServicingEvent(
          event.id,
          { bookings: [{ listingId: listing.id, quantity: 2 }], name: "Tab B" },
          initialRevision,
        ),
        updateServicingEvent(
          event.id,
          { bookings: [], name: "Tab A" },
          initialRevision,
        ),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const rejected = results.find((r) => r.status === "rejected");
      expect(rejected?.reason).toBeInstanceOf(StaleServicingEditError);
    });

    it("reports a missing event when a delete wins before the guarded batch", async () => {
      const { event } = await createServicingHold({ name: "Vanishing job" });
      const initialRevision = servicingStateRevision(event);
      using _raceDelete = aroundDbRead(readsAtomicEditLines, async (read) => {
        const result = await read();
        await deleteServicingEvent(event.id);
        return result;
      });
      await expect(
        updateServicingEvent(
          event.id,
          { bookings: [], name: "After delete" },
          initialRevision,
        ),
      ).rejects.toMatchObject({
        message: "servicing event not found",
        name: "ServicingNotFoundError",
      });
      expect(await getServicingEvent(event.id)).toBeNull();
    });

    it("reports a conflict if a saved hold disappears before the edit reads its lines", async () => {
      const { event } = await createServicingHold();
      const reads = makeCounter();
      using _overlap = aroundDbRead(
        (text) => readsServiceEvent(text) && reads.next() === 0,
        async (read) => {
          const original = await read();
          await updateServicingEvent(event.id, {
            bookings: [],
            name: "Released",
          });
          return original;
        },
      );
      await expect(
        updateServicingEvent(event.id, event, servicingStateRevision(event)),
      ).rejects.toMatchObject({
        current: { bookings: [], name: "Released" },
        name: "StaleServicingEditError",
      });
    });

    /** Await a refused edit and give back its stale-edit error. */
    const staleRefusal = async (
      attempt: Promise<unknown>,
    ): Promise<StaleServicingEditError> => {
      try {
        await attempt;
      } catch (error) {
        if (error instanceof StaleServicingEditError) return error;
        throw error;
      }
      throw new Error("Expected the edit to be refused");
    };

    /** Race one edit against a hold drift, and give back the refusal. */
    const refusedAfterHoldDrift = async (
      drift: (
        event: ServicingEvent,
        hall: Listing,
        studio: Listing,
      ) => Promise<void>,
    ): Promise<{
      event: ServicingEvent;
      hall: Listing;
      reason: StaleServicingEditError;
      studio: Listing;
    }> => {
      const [hall, studio] = await createDailyListingPair("Hall", "Studio");
      const event = await createAnnualInspectionEvent(hall, studio);
      const revision = servicingStateRevision(event);
      using _race = aroundDbRead(readsAtomicEditLines, async (read) => {
        const result = await read();
        await drift(event, hall, studio);
        return result;
      });
      const reason = await staleRefusal(
        updateServicingEvent(
          event.id,
          { bookings: event.bookings, name: "Renamed" },
          revision,
        ),
      );
      expect(reason).toBeInstanceOf(StaleServicingEditError);
      return { event, hall, reason, studio };
    };

    it("rejects inside the write guard if a held listing switches type after the first read", async () => {
      const { event } = await refusedAfterHoldDrift(async (_event, hall) => {
        await getDb().execute(
          sql`UPDATE listings SET listing_type = 'standard' WHERE id = ${hall.id}`,
        );
      });
      expect((await getServicingEvent(event.id))?.name).toBe(
        "Annual Inspection",
      );
    });

    it("rejects inside the write guard when a hold's type and parent path drift together", async () => {
      const { event, hall, reason, studio } = await refusedAfterHoldDrift(
        async (event, hall, studio) => {
          await getDb().execute(
            sql`UPDATE listings SET listing_type = 'standard' WHERE id = ${hall.id}`,
          );
          await getDb().execute(
            sql`UPDATE listing_attendees SET parent_listing_id = ${studio.id}
                 WHERE attendee_id = ${event.id} AND listing_id = ${hall.id}`,
          );
        },
      );
      expect(reason.current.listingTypes.get(hall.id)).toBe("standard");
      expect(
        reason.current.bookings.find(({ listingId }) => listingId === hall.id)
          ?.parentListingId,
      ).toBe(studio.id);
      expect((await getServicingEvent(event.id))?.name).toBe(
        "Annual Inspection",
      );
    });

    it("edits the hold in the chosen package, not the separate hold for the same day", () => {
      const span = {
        end_at: "2099-07-02T00:00:00Z",
        listing_id: 10,
        quantity: 1,
        start_at: "2099-07-01T00:00:00Z",
      };
      const standalone = bookingRow(span);
      const packaged = bookingRow({
        ...span,
        package_group_id: 7,
        parent_listing_id: 3,
        quantity: 2,
      });
      const hold = {
        date: "2099-07-01",
        durationDays: 1,
        listingId: 10,
        quantity: 1,
      };
      expect(bookingFromRow(standalone)).toEqual(hold);
      const saved = bookingFromRow(packaged);
      expect(saved).toEqual({
        ...hold,
        packageGroupId: 7,
        parentListingId: 3,
        quantity: 2,
      });
      const changed = { ...saved, quantity: 4 };
      const key = "10|2099-07-01T00:00:00Z|3|7";
      const lines = desiredLines({ bookings: [changed], name: "Repairs" }, [
        { booking: packaged, key },
        { booking: standalone, key: "10|2099-07-01T00:00:00Z|0|0" },
      ]);
      expect(lines).toEqual([
        {
          ...hold,
          exists: true,
          key,
          packageGroupId: 7,
          parentListingId: 3,
          quantity: 4,
        },
      ]);
    });

    it("rolls back an edit without a revision if the hold end changes during the write", async () => {
      const { holdId, listing } = await createHeldListing("Race Room", 1);
      const before = await getServicingEvent(holdId);
      await expect(
        withDbFault(
          sql`CREATE TRIGGER test_shift_servicing_end AFTER UPDATE ON attendees
              BEGIN
                UPDATE listing_attendees SET end_at = '2099-07-05T00:00:00.000Z'
                WHERE attendee_id = NEW.id;
              END`,
          "test_shift_servicing_end",
          () =>
            updateServicingEvent(holdId, {
              bookings: [
                { date: "2099-07-01", listingId: listing.id, quantity: 2 },
              ],
              name: "Race Room Updated",
            }),
        ),
      ).rejects.toMatchObject({ name: "ServicingInputError" });
      expect(await getServicingEvent(holdId)).toEqual(before);
    });
  },
);
