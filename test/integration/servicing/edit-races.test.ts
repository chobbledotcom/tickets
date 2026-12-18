import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { BUSINESS_COST } from "#accounting/accounts.ts";
import { KIND } from "#accounting/kinds.ts";
import { servicingStateRevision } from "#db/attendees/servicing-rules.ts";
import { sql } from "#db/sql.ts";
import { makeCounter } from "#shared/counter.ts";
import { expectHtml } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withDbFault } from "#test-utils/db-fault.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { aroundDbRead } from "#test-utils/db-helpers/row-check.ts";
import { givePlan, MONTHLY } from "#test-utils/db-helpers/subscriptions.ts";
import {
  createServicingHold,
  createTestServicingEvent,
  deleteServicingEvent,
  getServicingEvent,
  type ServicingEvent,
  servicingRowsForListing,
  updateServicingEvent,
} from "#test-utils/servicing.ts";
import { transfersOfKind } from "#test-utils/servicing-ledger.ts";
import { adminFormPost } from "#test-utils/session.ts";

const saveDraft = async (
  event: ServicingEvent,
  listingId: number,
  quantity = 2,
) => {
  const { response } = await adminFormPost(`/admin/servicing/${event.id}`, {
    name: "My draft",
    ...Object.fromEntries(
      event.bookings.map((held) => [`quantity${held.listingId}`, "0"]),
    ),
    [`quantity${listingId}`]: String(quantity),
    servicingFormKind: "event",
    servicingRevision: servicingStateRevision(event),
  });
  return response;
};

/** Pause after the first capacity check, before the batch can take the write lock. */
const afterPreflight = (intervene: () => Promise<unknown>) => {
  const reads = makeCounter();
  return aroundDbRead(
    (text) => text.includes(" AS ok0") && reads.next() === 0,
    async (read) => {
      const result = await read();
      await intervene();
      return result;
    },
  );
};

const schemaErrors = ["NOT NULL", "listing_attendees", "SQLITE_CONSTRAINT"];

describeWithEnv(
  "service event saves after preflight",
  { db: true, triggers: true },
  () => {
    for (const change of ["a no-op save", "a change and a change back"]) {
      it(`requires explicit replacement after ${change} with the same visible revision`, async () => {
        const { event, listing } = await createServicingHold({
          name: "Saved job",
        });
        using _race = afterPreflight(async () => {
          if (change !== "a no-op save") {
            await updateServicingEvent(event.id, {
              bookings: [],
              name: "Other job",
            });
          }
          await updateServicingEvent(event.id, event);
        });
        const html = await expectHtml(await saveDraft(event, listing.id), {
          contains: [
            "This service event changed while you were editing it.",
            "Replace the saved event with the details and holds above",
            'value="My draft"',
          ],
          notContains: schemaErrors,
          status: 409,
        });
        expect(html).toMatch(
          /<input(?=[^>]*name="servicingRevision")(?=[^>]*type="checkbox")(?=[^>]*required)[^>]*>/,
        );
        expect(await getServicingEvent(event.id)).toEqual(event);
      });
    }

    it("returns 404 when a delete wins the race", async () => {
      const { event, listing } = await createServicingHold();
      using _race = afterPreflight(() => deleteServicingEvent(event.id));
      await expectHtml(await saveDraft(event, listing.id), {
        notContains: [...schemaErrors, "My draft"],
        status: 404,
      });
      expect(await getServicingEvent(event.id)).toBeNull();
    });

    for (const [action, readIndex] of [
      ["delete after the form read", 0],
      ["delete after the last check", 1],
      ["business cost", 0],
      ["listing cost", 0],
    ] as const) {
      it(`returns 404 when deletion wins before the ${action} write`, async () => {
        const { event, listing } = await createServicingHold();
        const reads = makeCounter();
        using _race = aroundDbRead(
          (text) => text.includes("service_date") && reads.next() === readIndex,
          async (read) => {
            const result = await read();
            await deleteServicingEvent(event.id);
            return result;
          },
        );
        const path = `/admin/servicing/${event.id}`;
        const { response } = action.startsWith("delete")
          ? await adminFormPost(`${path}/delete`, {})
          : await adminFormPost(path, {
              amount: "12.00",
              targetListingId:
                action === "business cost" ? BUSINESS_COST : String(listing.id),
            });
        await expectHtml(response, { notContains: schemaErrors, status: 404 });
        expect(await getServicingEvent(event.id)).toBeNull();
        expect(await transfersOfKind(KIND.serviceCost)).toEqual([]);
      });
    }

    it("keeps the original hold when another booking takes the last place", async () => {
      const { event, listing } = await createServicingHold({
        listing: { maxAttendees: 2 },
      });
      using _race = afterPreflight(() =>
        createTestServicingEvent({
          bookings: [{ listingId: listing.id, quantity: 1 }],
          name: "Last place",
        }),
      );
      await expectHtml(await saveDraft(event, listing.id), {
        contains: ["Not enough spots available", 'value="My draft"'],
        notContains: schemaErrors,
        status: 422,
      });
      expect(await getServicingEvent(event.id)).toEqual(event);
      expect(
        (await servicingRowsForListing(listing.id)).map((row) => row.quantity),
      ).toEqual([1, 1]);
    });

    it("does not call a protected removal a shortage of places", async () => {
      const { event } = await createServicingHold();
      const target = await createTestListing({
        maxAttendees: 3,
        name: "Second room",
      });
      using _race = afterPreflight(() =>
        givePlan(event.id, "sub_protected", MONTHLY),
      );
      await expectHtml(await saveDraft(event, target.id), {
        contains: ["Failed to save the service event. Please try again."],
        notContains: [...schemaErrors, "Not enough spots available"],
        status: 422,
      });
      expect(await getServicingEvent(event.id)).toEqual(event);
      expect(await servicingRowsForListing(target.id)).toEqual([]);
    });

    it("propagates a different database failure on the revision guard even after another edit", async () => {
      const { event, listing } = await createServicingHold();
      const winner = { bookings: event.bookings, name: "Newer job" };
      using _race = afterPreflight(() =>
        updateServicingEvent(event.id, winner),
      );
      await expect(
        withDbFault(
          sql`CREATE TRIGGER reject_guard BEFORE INSERT ON listing_attendees
            WHEN NEW.listing_id IS NULL BEGIN
              SELECT RAISE(ABORT, 'guard trigger failed');
            END`,
          "reject_guard",
          () => saveDraft(event, listing.id),
        ),
      ).rejects.toThrow("guard trigger failed");
      expect(await getServicingEvent(event.id)).toMatchObject(winner);
    });

    it("propagates the same NOT NULL failure from an ordinary insert, not a guard", async () => {
      const { event } = await createServicingHold();
      const target = await createTestListing({
        maxAttendees: 3,
        name: "Studio",
      });
      await withDbFault(
        sql`CREATE TRIGGER bad_hold BEFORE INSERT ON listing_attendees
          WHEN NEW.listing_id IS NOT NULL BEGIN
            INSERT INTO listing_attendees (listing_id, attendee_id, quantity)
            VALUES (NULL, NEW.attendee_id, 1);
          END`,
        "bad_hold",
        async () => {
          const failure =
            "NOT NULL constraint failed: listing_attendees.listing_id";
          await expect(
            adminFormPost("/admin/servicing/new", {
              name: "New job",
              [`quantity${target.id}`]: "1",
            }),
          ).rejects.toThrow(failure);
          await expect(saveDraft(event, target.id)).rejects.toThrow(failure);
        },
      );
      expect(await getServicingEvent(event.id)).toEqual(event);
      expect(await servicingRowsForListing(target.id)).toEqual([]);
    });
  },
);
