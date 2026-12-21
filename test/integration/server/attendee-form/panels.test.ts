import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { CreateAttendeeResult } from "#db/attendee-types.ts";
import { attendeesApi } from "#db/attendees/api.ts";
import { moveTickets } from "#db/attendees/update.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import {
  expectHtmlResponse,
  expectIncludesAll,
  expectListingRowQuantity,
} from "#test-utils/assertions.ts";
import { everydayDailyListing } from "#test-utils/attendee-form/helpers.ts";
import { extractInputValue } from "#test-utils/csrf.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { bookAttendee } from "#test-utils/db-helpers/attendee-payments.ts";
import {
  createTestAttendee,
  getAttendeesRaw,
} from "#test-utils/db-helpers/attendees.ts";
import {
  createDailyTestListing,
  createTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { postListingSale } from "#test-utils/ledger.ts";
import {
  adminFormPost,
  adminGet,
  createTestManagerSession,
  testCookie,
} from "#test-utils/session.ts";

describeWithEnv(
  "server (unified attendee form) — edit-page panels",
  { db: true },
  () => {
    describe("bookings summary on the edit page", () => {
      it("lists each booked listing with its quantity and a total", async () => {
        const kayak = await createTestListing({
          maxAttendees: 50,
          maxQuantity: 5,
          name: "Kayak Trip",
        });
        const canoe = await createTestListing({
          maxAttendees: 50,
          maxQuantity: 5,
          name: "Canoe Trip",
        });
        const created = await attendeesApi.createAttendeeAtomic({
          bookings: [
            { listingId: kayak.id, quantity: 2 },
            { listingId: canoe.id, quantity: 3 },
          ],
          email: "booker@example.com",
          name: "Booker",
        });
        if (!created.success) throw new Error("setup");
        const attendeeId = created.attendees[0]!.id;

        const response = await adminGet(`/admin/attendees/${attendeeId}`);
        const html = await expectHtmlResponse(
          response,
          200,
          "Orders",
          "Kayak Trip",
          "Canoe Trip",
        );
        // Each listing's own row shows its quantity (Kayak→2, Canoe→3), so a
        // swapped grouping fails here, not just a wrong sum...
        expectListingRowQuantity(html, kayak.id, 2);
        expectListingRowQuantity(html, canoe.id, 3);
        // ...and the summary footer totals them (2 + 3 = 5).
        assertStringIncludes(html, '<td class="col-quantity">5</td>');
      });

      it("surfaces the checked-in status of a booking", async () => {
        const listing = await createTestListing({
          maxAttendees: 50,
          name: "Tour",
        });
        const attendee = await createTestAttendee(
          listing.id,
          listing.slug,
          "Arrived",
          "arrived@example.com",
        );
        await moveTickets("admit", [
          { attendeeId: attendee.id, count: 1, listingId: listing.id },
        ]);

        const response = await adminGet(`/admin/attendees/${attendee.id}`);
        const html = await expectHtmlResponse(response, 200, "This order");
        assertStringIncludes(
          html,
          '<td class="col-checkin"><span class="badge-ok">Yes</span></td>',
        );
      });
    });

    describe("ledger tab on the attendee page", () => {
      /** Seed an attendee with a fully-paid sale (so the statement has a sale
       * leg whose counterparty is the listing and a payment leg whose
       * counterparty is the card/bank singleton). */
      const seedLedgerAttendee = async (): Promise<number> => {
        const listing = await createTestListing({
          maxAttendees: 50,
          name: "Pottery Class",
        });
        const attendee = await createTestAttendee(
          listing.id,
          listing.slug,
          "Ledger Lou",
          "lou@example.com",
        );
        await postListingSale({
          attendeeId: attendee.id,
          gross: 2500,
          listingId: listing.id,
        });
        return attendee.id;
      };

      it("an owner sees the attendee's running-balance statement with counterparties", async () => {
        const id = await seedLedgerAttendee();
        const response = await awaitTestRequest(
          `/admin/attendees/${id}/ledger`,
          {
            cookie: await testCookie(),
          },
        );
        const html = await expectHtmlResponse(response, 200);
        expectIncludesAll(html, [
          "<th>Other side</th>",
          // The sale's counterparty links to the listing; the payment's is card/bank.
          "Pottery Class",
          "Card / bank",
        ]);
      });

      it("a manager's Ledger tab 404s and is absent from the strip (owner-only money movements)", async () => {
        // The tab exposes payment/refund/writeoff legs, so it is owner-only —
        // matching the standalone /admin/ledger* routes. Naming the URL directly
        // 404s (visibility IS authorization), and the strip never links it.
        const id = await seedLedgerAttendee();
        const managerCookie = await createTestManagerSession();
        const direct = await awaitTestRequest(`/admin/attendees/${id}/ledger`, {
          cookie: managerCookie,
        });
        expect(direct.status).toBe(404);
        const overview = await awaitTestRequest(`/admin/attendees/${id}`, {
          cookie: managerCookie,
        });
        const html = await expectHtmlResponse(overview, 200);
        assert(!html.includes(`/admin/attendees/${id}/ledger`));
        assert(!html.includes("<th>Other side</th>"));
      });
    });

    describe("daily defaults + mixed-timing alert on the edit page", () => {
      /** Book an attendee across `bookings` and return its rendered edit page. */
      const editPageHtmlForBookings = async (
        bookings: Parameters<
          typeof attendeesApi.createAttendeeAtomic
        >[0]["bookings"],
      ): Promise<string> => {
        const result = await attendeesApi.createAttendeeAtomic({
          bookings,
          email: "",
          name: "Timing",
        });
        if (!result.success) throw new Error("setup");
        const response = await adminGet(
          `/admin/attendees/${result.attendees[0]!.id}/edit`,
        );
        return response.text();
      };

      it("shows the mixed-timing alert when daily bookings differ in start date", async () => {
        const daily = await everydayDailyListing({ name: "Mixed Daily" });
        // Two distinct dates for one attendee — both daily, different starts.
        const html = await editPageHtmlForBookings([
          { date: "2026-06-15", listingId: daily.id, quantity: 1 },
          { date: "2026-06-20", listingId: daily.id, quantity: 1 },
        ]);
        assertStringIncludes(
          html,
          "Leave Start date and Length unchanged above to keep those dates.",
        );
      });

      it("warns when a rejected edit draft diverges from mixed timings and refuses invalid Length", async () => {
        const daily = await everydayDailyListing({ name: "Mixed Draft" });
        const result = await attendeesApi.createAttendeeAtomic({
          bookings: [
            { date: "2026-06-15", listingId: daily.id, quantity: 1 },
            { date: "2026-06-20", listingId: daily.id, quantity: 1 },
          ],
          email: "",
          name: "Timing",
        });
        if (!result.success) throw new Error("setup");
        const before = await getAttendeesRaw(daily.id);
        const { response } = await adminFormPost(
          `/admin/attendees/${result.attendees[0]!.id}`,
          {
            dayCount: "0",
            lineListing0: String(daily.id),
            name: "Timing",
            qty0: "1",
            startDate: "2026-06-15",
          },
        );
        const html = await expectHtmlResponse(
          response,
          422,
          "Choose a whole number from 1 to 90 for Length.",
          "Saving these dates will apply them to all daily listings.",
        );
        expect(extractInputValue(html, "startDate")).toBe("2026-06-15");
        expect(await getAttendeesRaw(daily.id)).toEqual(before);
      });

      it("does not show the mixed-timing alert when daily bookings are uniform", async () => {
        const daily = await everydayDailyListing({ name: "Uniform Daily" });
        const html = await editPageHtmlForBookings([
          { date: "2026-06-15", listingId: daily.id, quantity: 1 },
        ]);
        assert(!html.includes("different start dates or lengths"));
      });
    });

    describe("over-duration warnings", () => {
      /** Render the edit page for a create/book result, asserting it loaded. */
      const editPageHtml = async (
        result: CreateAttendeeResult,
      ): Promise<string> => {
        const attendeeId = result.success ? result.attendees[0]!.id : 0;
        const response = await adminGet(`/admin/attendees/${attendeeId}/edit`);
        return expectHtmlResponse(response, 200);
      };

      it("warns when the range is longer than a daily listing allows", async () => {
        const oneDay = await createDailyTestListing({
          durationDays: 1,
          name: "One Day",
        });
        const twoDay = await createDailyTestListing({
          durationDays: 2,
          name: "Two Day",
        });
        const result = await attendeesApi.createAttendeeAtomic({
          bookings: [
            { date: "2026-05-01", durationDays: 3, listingId: oneDay.id },
            { date: "2026-05-01", durationDays: 3, listingId: twoDay.id },
          ],
          email: "",
          name: "Over",
        });
        const html = await editPageHtml(result);
        // Per-listing warnings (singular + plural) and a top-of-page summary.
        expectIncludesAll(html, [
          "One Day is designed for up to 1 day, but the order spans 3.",
          "Two Day is designed for up to 2 days, but the order spans 3.",
          "Please double-check",
        ]);
      });

      it("no warning when the range fits the listing's duration", async () => {
        const daily = await createDailyTestListing({
          durationDays: 3,
          name: "Three Day",
        });
        const result = await bookAttendee(daily, {
          date: "2026-05-01",
          durationDays: 3,
        });
        const html = await editPageHtml(result);
        assert(!html.includes("Please double-check"));
      });
    });
  },
);
