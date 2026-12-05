import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAttendeeDirect } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { awaitTestRequest } from "#test-utils/mocks.ts";
import { recordQueries } from "#test-utils/record-queries.ts";
import {
  latestAttendee,
  submitBuyerOrder,
} from "#test-utils/reservation/helpers.ts";
import { adminGet, createTestManagerSession } from "#test-utils/session.ts";

describeWithEnv(
  "server (admin attendees) > overview dashboard and query budget",
  { db: true },
  () => {
    test("loads an attendee overview in batched round trips without full listing scans or duplicate contact reads", async () => {
      const listing = await createTestListing({
        maxAttendees: 20,
        name: "Autumn Retreat",
        unitPrice: 2500,
      });
      const extraListing = await createTestListing({
        maxAttendees: 20,
        name: "Unbooked Workshop",
        unitPrice: 1000,
      });
      expect(extraListing.id).toBeGreaterThan(0);

      // First booking creates a previous-booking history row for the same contact.
      const { attendee: previous } = await createTestAttendeeDirect(
        listing.id,
        "Alex Prior",
        "alex@example.com",
        1,
        "07700 900111",
      );
      const { attendee: current } = await createTestAttendeeDirect(
        listing.id,
        "Alex Current",
        "alex@example.com",
        2,
        "07700 900111",
      );

      // Warm request populates session/settings caches so we measure steady-state Overview reads.
      const warm = await adminGet(`/admin/attendees/${current.id}`);
      expect(warm.status).toBe(200);

      const seen: string[] = [];
      const restore = recordQueries(seen);
      const response = await (async () => {
        try {
          return await adminGet(`/admin/attendees/${current.id}`);
        } finally {
          restore();
        }
      })();
      expect(response.status).toBe(200);
      const html = await response.text();

      // Rendered dashboard carries the bare attendee name, stat strip, grid,
      // bookings, previous bookings, and recent activity.
      expectIncludesAll(html, [
        "<h1>Alex Current</h1>",
        'class="stat-strip"',
        'class="dashboard-grid dashboard-grid--asymmetric"',
        "Autumn Retreat",
        "Previous bookings",
        `/admin/attendees/${previous.id}`,
        "Recent activity",
        "Contact History",
      ]);
      assert(!html.includes("Attendee: Alex Current"));

      const allSql = seen.join("\n");
      const batches = seen.filter((entry) => entry.startsWith("batch["));

      // Round trips for steady-state Overview with previous bookings:
      // preamble (settings_version + session) + 3 batched round trips (core, overview, previous bookings).
      expect(batches).toHaveLength(3);
      expect(seen.length).toBeLessThanOrEqual(7);

      // Must not scan the full listings catalog on Overview.
      assert(!allSql.includes("FROM listings AS listing ORDER BY"));
      // Must read contact_preferences at most once (shared across email, phone, and previous bookings).
      const contactPrefReads = allSql.match(/FROM contact_preferences/g) ?? [];
      expect(contactPrefReads).toHaveLength(1);
      // Must use +attendee.kind so SQLite picks idx_attendees_ticket_token_index for previous bookings.
      assertStringIncludes(allSql, "+attendee.kind =");
    });

    test("gates owner-only ledger and send-email controls for managers on the overview dashboard", async () => {
      const listing = await createTestListing({
        maxAttendees: 10,
        name: "Paid Retreat",
        thankYouUrl: "https://example.com",
        unitPrice: 4000,
      });
      const submitted = await submitBuyerOrder(listing, {
        email: "balance@example.com",
        name: "Jordan Due",
      });
      expect(submitted.status).toBe(302);
      const attendee = await latestAttendee();

      const ownerHtml = await (
        await adminGet(`/admin/attendees/${attendee.id}`)
      ).text();
      expectIncludesAll(ownerHtml, [
        "<h1>Jordan Due</h1>",
        "£40 due",
        `/admin/attendees/${attendee.id}/ledger`,
        "Send an email to this attendee",
      ]);

      const managerCookie = await createTestManagerSession();
      const managerRes = await awaitTestRequest(
        `/admin/attendees/${attendee.id}`,
        { cookie: managerCookie },
      );
      expect(managerRes.status).toBe(200);
      const managerHtml = await managerRes.text();
      expectIncludesAll(managerHtml, ["<h1>Jordan Due</h1>", "£40 due"]);
      assert(!managerHtml.includes(`/admin/attendees/${attendee.id}/ledger`));
      assert(!managerHtml.includes("Send an email to this attendee"));
    });

    test("shows Free for zero-price attendees and omits empty previous-bookings and payment panels", async () => {
      const listing = await createTestListing({
        maxAttendees: 10,
        name: "Free Meetup",
        unitPrice: 0,
      });
      const { attendee } = await createTestAttendeeDirect(
        listing.id,
        "Sam Free",
        "sam-free@example.com",
        1,
      );

      const html = await (
        await adminGet(`/admin/attendees/${attendee.id}`)
      ).text();
      expectIncludesAll(html, [
        "<h1>Sam Free</h1>",
        '<div class="stat-value">Free</div>',
        "Free Meetup",
      ]);
      assert(!html.includes("Payment Details"));
      // Stat strip still carries the "Previous bookings" count (0), while the
      // table panel is omitted when empty.
      assert(!html.includes("Booking date"));
    });
  },
);
