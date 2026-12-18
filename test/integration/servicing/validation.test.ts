/** Service events can have no holds. Each hold needs a positive quantity. */
import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { expectFormErrorPage } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createDailyTestListing,
  createTestListing,
} from "#test-utils/db-helpers/listings.ts";
import type { TestFormValues } from "#test-utils/form-values.ts";
import {
  assertRedirectTo,
  createDatedServicingScenario,
  createServicingHold,
  createTestServicingEvent,
  expectRejects,
  getServicingEvent,
  type ServicingEvent,
} from "#test-utils/servicing.ts";
import { adminFormPost } from "#test-utils/session.ts";
import { useFeatures } from "#test-utils/settings.ts";

describeWithEnv(
  "servicing §14 — validation & negative paths",
  { db: true },
  () => {
    useFeatures("servicing");
    it("a blank name is rejected with the name-required error", async () => {
      const listing = await createTestListing({ maxAttendees: 10, name: "L" });
      await expectRejects(
        createTestServicingEvent({
          bookings: [{ listingId: listing.id, quantity: 1 }],
          name: "   ",
        }),
        /name/i,
      );
    });

    it("zero bookings creates an unlinked service event and rejects an invalid date", async () => {
      const event = await createTestServicingEvent({
        bookings: [],
        date: "2099-07-01",
        name: "Van MOT",
      });
      expect(event.bookings).toEqual([]);
      expect(event.date).toBe("2099-07-01");

      await expectRejects(
        createTestServicingEvent({
          bookings: [],
          date: "2099-99-99",
          name: "Bad Date",
        }),
        /YYYY-MM-DD/,
      );
    });

    it("a negative quantity is rejected, never stored (would skew capacity sums)", async () => {
      const listing = await createTestListing({ maxAttendees: 10, name: "L" });
      await expectRejects(
        createTestServicingEvent({
          bookings: [{ listingId: listing.id, quantity: -2 }],
          name: "Boiler Service",
        }),
      );
    });

    it("a daily listing booking without a start date is rejected at the route (date validation)", async () => {
      const listing = await createDailyTestListing({
        maxAttendees: 5,
        name: "L",
      });
      const { response } = await adminFormPost("/admin/servicing/new", {
        [`quantity${listing.id}`]: "1",
        name: "Bad Service",
        // Deliberately omitting start_date.
      });
      await expectFormErrorPage(
        response,
        "Choose a start date for daily listings.",
        422,
      );
    });

    const expectZeroDayCountRefused = async (
      path: string,
      listingId: number,
    ): Promise<void> => {
      const { response } = await adminFormPost(path, {
        dayCount: "0",
        name: "Zero-Day Service",
        startDate: "2026-07-01",
        [`quantity${listingId}`]: "1",
      });
      await expectFormErrorPage(
        response,
        "Enter a whole number from 1 to 90 for Days.",
        422,
      );
    };

    it("a day count below the declared minimum is refused on create, not clamped", async () => {
      // The rendered field declares min 1. The route must refuse the raw 0
      // through the field schema before the parser clamps it into a one-day
      // hold.
      const listing = await createDailyTestListing({
        maxAttendees: 5,
        name: "L",
      });
      await expectZeroDayCountRefused("/admin/servicing/new", listing.id);
    });

    it("a day count below the declared minimum is refused on edit", async () => {
      const { id, listing } = await createDatedServicingScenario();
      await expectZeroDayCountRefused(`/admin/servicing/${id}`, listing.id);
    });

    /** Create a servicing event through the route and return the stored
     *  event. The redirect must land on the new event's page. */
    const createEventByPost = async (
      payload: TestFormValues,
    ): Promise<ServicingEvent> => {
      const { response } = await adminFormPost("/admin/servicing/new", payload);
      expect(response.status).toBe(302);
      const location = response.headers.get("location") ?? "";
      response.body?.cancel();
      const eventId = Number(location.match(/\/admin\/servicing\/(\d+)/)?.[1]);
      expect(eventId).toBeGreaterThan(0);
      const event = await getServicingEvent(eventId);
      expect(event).not.toBeNull();
      return event!;
    };

    it("a day count at the declared minimum books a one-day hold", async () => {
      const listing = await createDailyTestListing({
        maxAttendees: 5,
        name: "L",
      });
      const event = await createEventByPost({
        dayCount: "1",
        name: "One-Day Service",
        startDate: "2026-07-01",
        [`quantity${listing.id}`]: "1",
      });
      expect(event.bookings[0]?.listingId).toBe(listing.id);
      expect(event.bookings[0]?.durationDays).toBe(1);
    });

    it("zero-quantity bookings are filtered so only positive-quantity bookings are saved", async () => {
      const listingA = await createTestListing({ maxAttendees: 10, name: "A" });
      const listingB = await createTestListing({ maxAttendees: 10, name: "B" });
      const event = await createEventByPost({
        [`quantity${listingA.id}`]: "0",
        [`quantity${listingB.id}`]: "2",
        name: "Filtered Service",
      });
      // Only the positive-quantity booking on listingB was saved.
      const bookings = event.bookings;
      expect(bookings).toHaveLength(1);
      expect(bookings[0]?.listingId).toBe(listingB.id);
      expect(bookings[0]?.quantity).toBe(2);
    });

    it("distinguishes a malformed daily date from a missing date", async () => {
      const { id, listing } = await createDatedServicingScenario();
      const { response } = await adminFormPost(`/admin/servicing/${id}`, {
        [`quantity${listing.id}`]: "1",
        name: "Invalid date",
        startDate: "2027-02-29",
      });
      await expectFormErrorPage(response, "Enter a valid start date.", 422);
    });

    it("a daily hold with no start date leaves the draft on the edit page", async () => {
      const { id, listing } = await createDatedServicingScenario();
      const { response } = await adminFormPost(`/admin/servicing/${id}`, {
        [`quantity${listing.id}`]: "1",
        name: "Updated",
        // Deliberately omitting start_date.
      });
      expect(response.status).toBe(422);
      assertStringIncludes(await response.text(), 'value="Updated"');
    });

    it("duplicating a full-capacity event redirects back with an error (duplicate catch block)", async () => {
      // Exercises the try/catch in handleServicingDuplicatePost: duplicateServicingEvent
      // calls createServicingEvent which throws when the listing is at capacity.
      const { id } = await createServicingHold({
        listing: { maxAttendees: 1, name: "Tiny" },
        quantity: 1,
      });
      // The listing now has 1/1 capacity used. Duplicating would need another slot.
      const { response } = await adminFormPost(
        `/admin/servicing/${id}/duplicate`,
        {},
      );
      assertRedirectTo(response, `/admin/servicing/${id}`);
    });

    it("expectRejects meta: fails the enclosing test when the promise resolves", async () => {
      // This meta-test covers the 'promise resolved' path in expectRejects that
      // normal rejection tests can never reach (promise always rejects there).
      let threw = false;
      try {
        await expectRejects(Promise.resolve());
      } catch {
        threw = true;
      }
      expect(threw).toBe(true);
    });

    it("duplicate listings in one submission are rejected even on different dates", async () => {
      const first = await createDailyTestListing({
        maxAttendees: 10,
        name: "First",
      });
      const second = await createDailyTestListing({
        maxAttendees: 10,
        name: "Second",
      });
      for (const secondDate of ["2026-07-01", "2026-07-02"]) {
        await expectRejects(
          createTestServicingEvent({
            bookings: [
              { date: "2026-07-01", listingId: first.id, quantity: 1 },
              { date: secondDate, listingId: first.id, quantity: 1 },
            ],
            name: "Boiler Service",
          }),
          /hold each listing only once/,
        );
      }
      // Distinct listings on different dates are fine (control).
      const ok = await createTestServicingEvent({
        bookings: [
          { date: "2026-07-01", listingId: first.id, quantity: 1 },
          { date: "2026-07-02", listingId: second.id, quantity: 1 },
        ],
        name: "Two-Listing Service",
      });
      expect(ok.id).toBeGreaterThan(0);
    });
  },
);
