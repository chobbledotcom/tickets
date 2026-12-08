import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  seedDailyListingBookedOnOneDay,
  seedListingWithAttendees,
  seedSingleAttendeeListing,
  useResend,
} from "#test/integration/server/bulk-email/helpers.ts";
import {
  expectHtmlResponse,
  expectIncludesAll,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";
import { testStatus } from "#test-utils/status-tests.ts";

describeWithEnv("server bulk email > compose", { db: true }, () => {
  describe("GET /admin/emails", () => {
    it("renders the compose page for an owner", async () => {
      expectHtmlResponse(
        await adminGet("/admin/emails"),
        200,
        "Send a bulk email",
        "Audience",
      );
    });

    it("shows the disabled notice when no own provider is configured", async () => {
      const html = await (await adminGet("/admin/emails")).text();
      expectIncludesAll(html, [
        "Heads up",
        // The notice must say why, not just that something is wrong.
        "configured your own email provider",
      ]);
    });

    it("hides the disabled notice when a bulk provider is configured", async () => {
      useResend();
      const html = await (await adminGet("/admin/emails")).text();
      assert(!html.includes("Heads up"));
    });

    it("targets a single listing via ?listing", async () => {
      const listing = await seedListingWithAttendees();
      const html = await (
        await adminGet(`/admin/emails?listing=${listing.id}`)
      ).text();
      expectIncludesAll(html, [
        `<input name="listingId" type="hidden" value="${listing.id}">`,
        "<p>Customers of Gig</p>",
      ]);
    });

    testStatus(404, {
      "404s for a non-existent listing": () =>
        adminGet("/admin/emails?listing=9999"),
      "404s for a non-numeric listing": () =>
        adminGet("/admin/emails?listing=abc"),
    });

    it("falls back to the default audience for an unknown one", async () => {
      expectHtmlResponse(
        await adminGet("/admin/emails?audience=bogus"),
        200,
        "Send a bulk email",
      );
    });

    it("accepts an explicit valid audience", async () => {
      const html = await (
        await adminGet("/admin/emails?audience=upcoming")
      ).text();
      assertStringIncludes(html, '<option selected value="upcoming">');
    });

    it("prefills a saved draft and counts a single recipient", async () => {
      const listing = await seedSingleAttendeeListing();
      await adminFormPost("/admin/emails/preview", {
        body: "Saved body",
        listingId: String(listing.id),
        marketing: "1",
        subject: "Saved subject",
      });
      const html = await (
        await adminGet(`/admin/emails?listing=${listing.id}`)
      ).text();
      expectIncludesAll(html, [
        'value="Saved subject"',
        "checked",
        "recipient. That's everyone",
      ]);
      assert(!html.includes("recipients"));
    });

    it("targets one day of a listing via ?listing&day", async () => {
      const listing = await seedDailyListingBookedOnOneDay();
      const html = await (
        await adminGet(`/admin/emails?listing=${listing.id}&day=2026-03-02`)
      ).text();
      expectIncludesAll(html, [
        `<input name="listingId" type="hidden" value="${listing.id}">`,
        '<input name="day" type="hidden" value="2026-03-02">',
        "<p>Customers of Term on Monday 2 March 2026</p>",
      ]);
    });

    it("404s for a day it cannot honour", async () => {
      const listing = await seedDailyListingBookedOnOneDay();
      for (const query of [
        `listing=${listing.id}&day=not-a-day`,
        `listing=${listing.id}&day=2026-02-30`,
        `listing=${listing.id}&day=`,
        "day=2026-03-02",
        "listing=9999&day=2026-03-02",
        // A real day of a real listing that nobody booked: the target resolves,
        // then the empty recipient set is refused.
        `listing=${listing.id}&day=2026-03-09`,
      ]) {
        const response = await adminGet(`/admin/emails?${query}`);
        expect(response.status).toBe(404);
      }
    });
  });
});
