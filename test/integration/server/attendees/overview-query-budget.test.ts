import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAttendeeDirect } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import {
  measureWarmRequest,
  recordQueries,
} from "#test-utils/record-queries.ts";
import {
  latestAttendee,
  submitBuyerOrder,
} from "#test-utils/reservation/helpers.ts";
import { adminGet, createTestManagerSession } from "#test-utils/session.ts";

const overviewHtmlFor = async (attendeeId: number): Promise<string> => {
  const response = await adminGet(`/admin/attendees/${attendeeId}`);
  expect(response.status).toBe(200);
  return response.text();
};

describeWithEnv(
  "server (admin attendees) > overview dashboard and query budget",
  { db: true },
  () => {
    it("loads an attendee overview in batched round trips without full listing scans or duplicate contact reads", async () => {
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

      // The schema check runs once per client. Install both counters first.
      const log: string[] = [];
      const restore = recordQueries(log);
      const read = () => overviewHtmlFor(current.id);
      const visit = async () => {
        const start = log.length;
        const html = await read();
        return { html, seen: log.slice(start) };
      };
      const { calls, result } = await measureWarmRequest(read, visit).finally(
        restore,
      );
      const { html, seen } = result;

      // Rendered record sheet carries the bare attendee name, the pinned
      // detail rail, the reading column (this order first, activity last),
      // bookings, previous bookings, and recent activity.
      expectIncludesAll(html, [
        "<h1>Alex Current</h1>",
        'class="record-sheet attendee-record"',
        'class="record-sheet-sidebar"',
        'class="record-sheet-document"',
        "This order",
        "Autumn Retreat",
        "Total value",
        "<h3>Past Orders</h3>",
        "<h3>Customer Details</h3>",
        `/admin/attendees/${previous.id}`,
        "Recent activity",
        "Contact history",
      ]);
      expect(html.indexOf("<h3>This order</h3>")).toBeLessThan(
        html.indexOf("<h3>Customer Details</h3>"),
      );
      expect(html.indexOf("<h3>Customer Details</h3>")).toBeLessThan(
        html.indexOf("<h3>Past Orders</h3>"),
      );
      expect(html.lastIndexOf("<h3>Past Orders</h3>")).toBeLessThan(
        html.indexOf("<h3>Recent activity</h3>"),
      );
      assert(!html.includes("Attendee: Alex Current"));

      const allSql = seen.join("\n");
      const batches = seen.filter((entry) => entry.startsWith("batch["));

      // One batch each for access, the record, the overview and past orders.
      expect(batches).toHaveLength(4);
      expect(calls).toBeLessThanOrEqual(4);

      // Must not scan the full listings catalog on Overview.
      assert(!allSql.includes("FROM listings AS listing ORDER BY"));
      // Must read contact_preferences at most once (shared across email, phone, and previous bookings).
      const contactPrefReads = allSql.match(/FROM contact_preferences/g) ?? [];
      expect(contactPrefReads).toHaveLength(1);
      // Must use +attendee.kind so SQLite picks idx_attendees_ticket_token_index for previous bookings.
      assertStringIncludes(allSql, "+attendee.kind =");
    });

    it("gates owner-only ledger and send-email controls for managers on the overview dashboard", async () => {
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

      const ownerHtml = await overviewHtmlFor(attendee.id);
      expectIncludesAll(ownerHtml, [
        "<h1>Jordan Due</h1>",
        "£40 due",
        `/admin/attendees/${attendee.id}/ledger`,
        "Send email",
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
      assert(!managerHtml.includes("Send email"));
    });

    it("shows Free for zero-price attendees and omits empty previous-bookings and payment panels", async () => {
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

      const html = await overviewHtmlFor(attendee.id);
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
