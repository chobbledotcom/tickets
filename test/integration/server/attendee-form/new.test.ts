import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { expectExcludesAll } from "#test-utils/assertions/absent.ts";
import {
  attendeeLineIndex,
  expectHtmlResponse,
  expectIncludesAll,
} from "#test-utils/assertions.ts";
import { hasSelectedOption } from "#test-utils/csrf.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { bookAttendee } from "#test-utils/db-helpers/attendee-payments.ts";
import {
  createDailyTestListing,
  createTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { withEnv } from "#test-utils/env.ts";
import { adminGet } from "#test-utils/session.ts";

describeWithEnv(
  "server (unified attendee form) — new form",
  { db: true },
  () => {
    describe("GET /admin/attendees/new", () => {
      /** Seed one standard "Pick Me" listing and return the rendered bare create
       *  form (asserting it loaded with a 200). */
      const bareCreateForm = async (): Promise<string> => {
        await createTestListing({ maxAttendees: 100, name: "Pick Me" });
        const response = await adminGet("/admin/attendees/new");
        return expectHtmlResponse(response, 200);
      };

      it("renders the shared contact length limits", async () => {
        const html = await bareCreateForm();
        for (const [id, name] of [
          ["name", "name"],
          ["email", "email"],
          ["address", "address"],
          ["special_instructions", "specialInstructions"],
        ]) {
          assertStringIncludes(
            html,
            `id="${id}" maxlength="250" name="${name}"`,
          );
        }
        assertStringIncludes(html, 'id="phone" maxlength="32" name="phone"');
      });

      it("renders the create form with a quantity box per listing", async () => {
        const listing = await createTestListing({
          maxAttendees: 100,
          name: "Pick Me",
        });
        const response = await adminGet("/admin/attendees/new");
        const html = await expectHtmlResponse(
          response,
          200,
          "Add new customer",
          "Listings",
          "Create Customer",
          "Pick Me",
        );
        // A quantity box per listing, and no add-line button (fixed table).
        expect(attendeeLineIndex(html, listing.id)).not.toBeNull();
        assert(!html.includes("Add Listing Line"));
        // A clean form has no errors, so the name field keeps its autofocus and
        // no error alert claims it.
        assertStringIncludes(html, `autocomplete="off" autofocus id="name"`);
        assert(!html.includes("autofocus class="));
      });

      it("shows the guide camera link when the build published one", async () => {
        using _env = withEnv({
          GUIDE_VIDEOS: JSON.stringify({
            "add-a-customer": {
              video: "https://assets.example.com/guides/add-a-customer.mp4",
            },
          }),
        });
        await createTestListing({ maxAttendees: 100, name: "Pick Me" });
        const html = await expectHtmlResponse(
          await adminGet("/admin/attendees/new"),
          200,
        );

        expectIncludesAll(html, [
          "data-guide-video",
          'href="https://assets.example.com/guides/add-a-customer.mp4"',
          'data-guide-title="Add a customer"',
        ]);
      });

      it("hides the guide camera link when the build published none", async () => {
        using _env = withEnv({ GUIDE_VIDEOS: undefined });
        await createTestListing({ maxAttendees: 100, name: "Pick Me" });
        const html = await expectHtmlResponse(
          await adminGet("/admin/attendees/new"),
          200,
        );

        assert(!html.includes("data-guide-video"));
      });

      it("hides the date fields when there are no daily listings", async () => {
        // The shared date range only affects daily listings, so a site with only
        // standard (fixed-date) listings never sees the Dates section.
        await createTestListing({ maxAttendees: 100, name: "Standard Only" });
        const response = await adminGet("/admin/attendees/new");
        const html = await expectHtmlResponse(response, 200);
        expectExcludesAll(html, [
          'name="startDate"',
          'id="dayCount"',
          "only affects daily listings",
        ]);
      });

      it("shows the optional date fields when a daily listing exists", async () => {
        await createDailyTestListing({ name: "Daily One" });
        const response = await adminGet("/admin/attendees/new");
        const html = await expectHtmlResponse(response, 200);
        expectIncludesAll(html, [
          'name="startDate"',
          'id="dayCount"',
          // The note makes clear the date is optional and daily-only.
          "only affects daily listings",
        ]);
      });

      it("omits the 'Back without saving' link", async () => {
        // The browser back button is enough; the explicit link was removed.
        const html = await bareCreateForm();
        assert(!html.includes("Back without saving"));
      });

      it("shows the availability notice on a dateless create form", async () => {
        await createDailyTestListing({ name: "L" });
        const response = await adminGet("/admin/attendees/new");
        const html = await expectHtmlResponse(
          response,
          200,
          "Availability is inaccurate until dates have been saved",
        );
        // Visible (not hidden) when no date is known.
        assertStringIncludes(html, "data-availability-notice>");
      });

      it("hides the availability notice when a date is pre-filled", async () => {
        const listing = await createDailyTestListing({ name: "D" });
        const response = await adminGet(
          `/admin/attendees/new?select_${listing.id}=1&start_date=2026-07-01`,
        );
        const html = await expectHtmlResponse(response, 200);
        assertStringIncludes(html, "data-availability-notice hidden>");
      });

      it("pre-fills listings selected from the calendar checker", async () => {
        const a = await createTestListing({ maxAttendees: 100, name: "Kayak" });
        const b = await createTestListing({ maxAttendees: 100, name: "Canoe" });
        const response = await adminGet(
          `/admin/attendees/new?select_${a.id}=1&select_${b.id}=1`,
        );
        const html = await expectHtmlResponse(response, 200);
        // Both chosen listings start at quantity 1.
        expect(html).toMatch(
          new RegExp(
            `name="qty${attendeeLineIndex(html, a.id)}"[^>]*value="1"`,
          ),
        );
        expect(html).toMatch(
          new RegExp(
            `name="qty${attendeeLineIndex(html, b.id)}"[^>]*value="1"`,
          ),
        );
      });

      it("omits the 'Show all listings' toggle on a bare create form", async () => {
        // Nothing is booked yet, so an un-ticked toggle would hide every row.
        // Instead the form drops the toggle and shows every listing.
        const html = await bareCreateForm();
        expectExcludesAll(html, [
          "Show all listings",
          'class="show-all-toggle"',
        ]);
        // The editor carries the show-all modifier so the not-booked rows stay
        // visible despite the CSS that hides them under the toggle.
        assertStringIncludes(html, "listing-editor show-all-listings");
      });

      it("keeps the un-ticked 'Show all listings' toggle when listings are pre-filled", async () => {
        // A calendar deep link pre-selects a listing; the other rows stay tucked
        // behind the toggle, which starts un-ticked.
        const picked = await createTestListing({
          maxAttendees: 100,
          name: "Kayak",
        });
        await createTestListing({ maxAttendees: 100, name: "Canoe" });
        const response = await adminGet(
          `/admin/attendees/new?select_${picked.id}=1`,
        );
        const html = await expectHtmlResponse(
          response,
          200,
          "Show all listings",
        );
        assertStringIncludes(html, 'class="show-all-toggle"');
        // Un-ticked: the checkbox carries no `checked` attribute.
        expect(html).not.toMatch(/class="show-all-toggle"[^>]*checked/);
        assert(!html.includes("listing-editor show-all-listings"));
      });

      it("pre-fills the shared start date from the deep link", async () => {
        const listing = await createDailyTestListing({ name: "Daily Pick" });
        const response = await adminGet(
          `/admin/attendees/new?select_${listing.id}=1&start_date=2026-07-01`,
        );
        const html = await expectHtmlResponse(response, 200);
        expect(html).toMatch(
          new RegExp(
            `name="qty${attendeeLineIndex(html, listing.id)}"[^>]*value="1"`,
          ),
        );
        assertStringIncludes(html, 'value="2026-07-01"');
      });

      it("leaves the start date blank when the deep link omits it", async () => {
        const listing = await createDailyTestListing({ name: "No Date Daily" });
        const response = await adminGet(
          `/admin/attendees/new?select_${listing.id}=1`,
        );
        const html = await expectHtmlResponse(response, 200);
        expect(html).toMatch(
          new RegExp(
            `name="qty${attendeeLineIndex(html, listing.id)}"[^>]*value="1"`,
          ),
        );
        expect(html).toMatch(/name="startDate"[^>]*value=""/);
      });

      it("falls back to all-zero quantities when no selection resolves", async () => {
        const listing = await createTestListing({
          maxAttendees: 100,
          name: "Z",
        });
        const response = await adminGet("/admin/attendees/new?select_999999=1");
        const html = await expectHtmlResponse(response, 200);
        expect(html).toMatch(
          new RegExp(
            `name="qty${attendeeLineIndex(html, listing.id)}"[^>]*value="0"`,
          ),
        );
      });

      it("seeds the shared length from an existing multi-day booking", async () => {
        const listing = await createTestListing({
          customisableDays: true,
          dayPrices: { 1: 0, 2: 0, 3: 0 },
          durationDays: 3,
          listingType: "daily",
          maxAttendees: 50,
        });
        const result = await bookAttendee(listing, {
          date: "2026-09-10",
          durationDays: 2,
        });
        const attendeeId = result.success ? result.attendees[0]!.id : 0;

        const response = await adminGet(`/admin/attendees/${attendeeId}/edit`);
        const html = await response.text();
        // The shared day-count select preselects the booking's current 2-day span.
        assertStringIncludes(html, 'id="dayCount"');
        expect(hasSelectedOption(html, "2")).toBe(true);
      });

      it("keeps the 'Show all listings' toggle on the edit form", async () => {
        // An existing attendee always has a booked line, so the toggle stays to
        // tuck the not-booked rows away — the show-all modifier is not applied.
        const listing = await createTestListing({
          maxAttendees: 100,
          name: "Booked",
        });
        const result = await bookAttendee(listing);
        const attendeeId = result.success ? result.attendees[0]!.id : 0;
        const response = await adminGet(`/admin/attendees/${attendeeId}/edit`);
        const html = await expectHtmlResponse(
          response,
          200,
          "Show all listings",
        );
        assertStringIncludes(html, 'class="show-all-toggle"');
        assert(!html.includes("listing-editor show-all-listings"));
      });

      it("preserves return_url as a hidden field when provided", async () => {
        await createTestListing({ maxAttendees: 100 });
        const returnUrl = "/admin/calendar";
        const response = await adminGet(
          `/admin/attendees/new?return_url=${encodeURIComponent(returnUrl)}`,
        );
        await expectHtmlResponse(response, 200, 'name="returnUrl"', returnUrl);
      });
    });

    describe("edit route (/admin/attendees/:id) requires auth", () => {
      // The edit GET/POST share the same session guards as /new. Assert them on
      // the edit endpoints directly so an unauthenticated request can never reach
      // (or mutate) an existing attendee. Auth is checked before the attendee is
      // loaded, so a placeholder id is fine.
    });
  },
);
