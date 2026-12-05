import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { attendeesApi } from "#db/attendees/api.ts";
import { takePooledSiteForBuyer } from "#db/built-sites/claims.ts";
import { getAssignableBuiltSites, insertBuiltSite } from "#db/built-sites.ts";
import { range } from "#fp";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  bookedAttendee,
  createPaidTestAttendee,
  resaveAttendee,
} from "#test-utils/db-helpers/attendee-payments.ts";
import {
  bookTestAttendee,
  createTestAttendee,
} from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import {
  createTierListing,
  planListing,
} from "#test-utils/db-helpers/site-plans.ts";
import { withEnv } from "#test-utils/env.ts";
import { postListingSale, refundBookedOrder } from "#test-utils/ledger.ts";
import { recordQueries } from "#test-utils/record-queries.ts";
import { adminGet } from "#test-utils/session.ts";

/** The words of the warning about a plan with no site. */
const PLAN_WARNING =
  "Site Plan: no site is assigned yet. Add or build sites on the Built Sites page. Then click Re-send notification on the attendee's Actions tab.";

const nothingMore = (): Promise<void> => Promise.resolve();

/** The text of one load of an admin page. */
const pageText = async (path: string): Promise<string> =>
  (await adminGet(path)).text();

/** A listing that is not a plan, at 300. */
const plainListing = () =>
  createTestListing({ maxAttendees: 100, name: "Plain", unitPrice: 300 });

/** Paid buyers `from` to `to` of a plan listing, each with its own payment. */
const addPlanBuyers = async (
  planId: number,
  stem: string,
  from: number,
  to: number,
): Promise<void> => {
  for (const at of range(from, to)) {
    await createPaidTestAttendee(
      planId,
      `Buyer ${at}`,
      `buyer${at}@test.com`,
      `pi_${stem}_${at}`,
      300,
    );
  }
};

/** One attendee who books two plan listings in one order. */
const twoPlanBuyer = async (
  plans: readonly [{ id: number }, { id: number }],
  buyer: { email: string; name: string; paymentId: string },
) => {
  const attendee = bookedAttendee(
    await attendeesApi.createAttendeeAtomic({
      bookings: plans.map(({ id }) => ({ listingId: id })),
      ...buyer,
    }),
  );
  await resaveAttendee(attendee);
  return attendee;
};

/** The statements of one load of an admin page that match, and the text of
 * the page. */
const readsOfPage = async (
  path: string,
  matches: (statement: string) => boolean,
): Promise<{ reads: number; text: string }> => {
  const seen: string[] = [];
  const restore = recordQueries(seen);
  const text = await pageText(path).finally(restore);
  return { reads: seen.filter(matches).length, text };
};

/** The reads of encrypted attendee details on the page of a paid buyer of
 * the listing, and the text of the page. */
const detailReadsOfBuyerPage = async (listingId: number, paymentId: string) => {
  const email = `${paymentId}@test.com`;
  const buyer = await createPaidTestAttendee(listingId, "B", email, paymentId);
  return readsOfPage(`/admin/attendees/${buyer.id}`, (statement) =>
    statement.includes("pii_blob"),
  );
};

/** The reads of encrypted attendee details in one load of the attendees
 * page. */
const detailReadsOfAttendeesPage = async (): Promise<number> =>
  (
    await readsOfPage("/admin/attendees", (statement) =>
      statement.includes("pii_blob"),
    )
  ).reads;

/** The reads of payment references in one load of a listing's attendees tab,
 * and the text of the tab. */
const referenceReadsOfRoster = (listingId: number) =>
  readsOfPage(`/admin/listing/${listingId}/attendees`, (statement) =>
    statement.includes("SELECT DISTINCT attendee_id FROM processed_payments"),
  );

/** A paid plan sale: its payment reference (empty for none), what happens
 * after the sale, and whether the attendee page warns. A sale with no
 * payment reference never completed, so it owes no site yet. A refunded
 * sale owes none. */
const PAID_PLAN_CASES: [
  string,
  string,
  (attendeeId: number, listingId: number) => Promise<unknown>,
  boolean,
][] = [
  ["an incomplete payment shows no warning", "", nothingMore, false],
  [
    "a fully paid plan sale with one payment reference warns that no site is assigned",
    "pi_site_plan_paid",
    nothingMore,
    true,
  ],
  [
    "a refunded plan sale shows no warning",
    "pi_site_plan_refunded",
    refundBookedOrder,
    false,
  ],
];

describeWithEnv(
  "server (admin attendees) > plan bookings without a site",
  { db: true },
  () => {
    describe("GET /admin/attendees/:attendeeId overview", () => {
      test("a plan booking shows no site assigned yet until a site is claimed", async () => {
        using _env = withEnv({ CAN_BUILD_SITES: "true" });
        await createTierListing();
        const listing = await planListing("Site Plan");
        const attendee = await createTestAttendee(
          listing.id,
          listing.slug,
          "John Doe",
          "john@example.com",
        );

        const owed = await adminGet(`/admin/attendees/${attendee.id}`);
        const before = await owed.text();
        expectIncludesAll(before, ["Site Plan", "no site is assigned yet"]);

        await insertBuiltSite("Pooled", "pooled.test", "", "", true);
        const pool = await getAssignableBuiltSites();
        await takePooledSiteForBuyer(
          pool,
          attendee.id,
          [listing.id],
          listing.id,
        );

        const served = await adminGet(`/admin/attendees/${attendee.id}`);
        const after = await served.text();
        assertStringIncludes(after, "Site Plan");
        assert(!after.includes("no site is assigned yet"));
      });

      test("decrypts the attendee once to find a plan buyer's warning", async () => {
        using _env = withEnv({ CAN_BUILD_SITES: "true" });
        await createTierListing();
        const plain = await plainListing();
        const plan = await planListing("Site Plan");

        const withoutPlan = await detailReadsOfBuyerPage(plain.id, "pi_a");
        const withPlan = await detailReadsOfBuyerPage(plan.id, "pi_b");

        expect(withPlan.reads).toBe(withoutPlan.reads);
        assertStringIncludes(withPlan.text, PLAN_WARNING);
      });

      for (const [name, paymentId, afterSale, shown] of PAID_PLAN_CASES) {
        test(name, async () => {
          using _env = withEnv({ CAN_BUILD_SITES: "true" });
          await createTierListing();
          const plan = await planListing("Site Plan");
          const attendee = await createPaidTestAttendee(
            plan.id,
            "Plan Buyer",
            "buyer@test.com",
            paymentId,
            300,
          );
          await afterSale(attendee.id, plan.id);

          const html = await pageText(`/admin/attendees/${attendee.id}`);
          assertStringIncludes(html, "Site Plan");
          expect(html.includes(PLAN_WARNING)).toBe(shown);
        });
      }

      test("a claim on a refunded plan row still serves the active plan", async () => {
        using _env = withEnv({ CAN_BUILD_SITES: "true" });
        await createTierListing();
        const refundedPlan = await planListing("Refunded Plan");
        const activePlan = await planListing("Active Plan");
        // A payment reference completes the sale, so the buyer is owed a site
        // and the cue shows until a claim serves them.
        const attendee = await twoPlanBuyer([refundedPlan, activePlan], {
          email: "alice@test.com",
          name: "Alice",
          paymentId: "pi_two_plans",
        });
        // The refunded plan was paid and served before its refund.
        await postListingSale({
          attendeeId: attendee.id,
          gross: 300,
          listingId: refundedPlan.id,
        });
        const owed = await adminGet(`/admin/attendees/${attendee.id}`);
        assertStringIncludes(await owed.text(), "no site is assigned yet");

        await insertBuiltSite("Stale Claim", "stale.test", "", "", true);
        const pool = await getAssignableBuiltSites();
        await takePooledSiteForBuyer(
          pool,
          attendee.id,
          [refundedPlan.id],
          refundedPlan.id,
        );
        await refundBookedOrder(attendee.id, refundedPlan.id);

        const html = await pageText(`/admin/attendees/${attendee.id}`);
        // The claim on the refunded plan holds the buyer's one site, so no
        // row asks for a second one.
        assert(!html.includes("no site is assigned yet"));
      });

      test("a refunded first plan row does not make an incomplete second row owe a site", async () => {
        using _env = withEnv({ CAN_BUILD_SITES: "true" });
        await createTierListing();
        const refundedPlan = await planListing("Refunded Plan");
        const unpaidPlan = await planListing("Unpaid Plan");
        // No payment reference: the sale of the second plan never completed.
        const attendee = await twoPlanBuyer([refundedPlan, unpaidPlan], {
          email: "una@test.com",
          name: "Una",
          paymentId: "",
        });
        for (const plan of [refundedPlan, unpaidPlan]) {
          await postListingSale({
            attendeeId: attendee.id,
            gross: 300,
            listingId: plan.id,
          });
        }
        await refundBookedOrder(attendee.id, refundedPlan.id);

        const html = await pageText(`/admin/attendees/${attendee.id}`);
        expectIncludesAll(html, ["Refunded Plan", "Unpaid Plan"]);
        assert(!html.includes("no site is assigned yet"));
      });

      test("one site serves a combined purchase of two plan listings", async () => {
        using _env = withEnv({ CAN_BUILD_SITES: "true" });
        await createTierListing();
        const first = await planListing("First Plan");
        const second = await planListing("Second Plan");
        const attendee = await bookTestAttendee([
          { listingId: first.id },
          { listingId: second.id },
        ]);

        await insertBuiltSite("Combined", "combined.test", "", "", true);
        const pool = await getAssignableBuiltSites();
        // The claim records the first listing only, so the cue must judge
        // the buyer as a whole — the second row may not keep its warning.
        await takePooledSiteForBuyer(pool, attendee.id, [first.id], first.id);

        const served = await adminGet(`/admin/attendees/${attendee.id}`);
        const after = await served.text();
        expectIncludesAll(after, ["First Plan", "Second Plan"]);
        assert(!after.includes("no site is assigned yet"));
      });
    });

    describe("GET /admin/attendees lists many plan buyers", () => {
      test("sums up their warnings inside the database call budget", async () => {
        using _env = withEnv({ CAN_BUILD_SITES: "true" });
        await createTierListing();
        const plan = await planListing("Site Plan");
        const buyers = 45;
        await addPlanBuyers(plan.id, "many", 0, buyers);

        const page = await adminGet("/admin/attendees");

        expect(page.status).toBe(200);
        assertStringIncludes(
          await page.text(),
          `${buyers} attendees on this page have warnings`,
        );
      });

      test("reads no encrypted attendee details to find a plan buyer's warning", async () => {
        using _env = withEnv({ CAN_BUILD_SITES: "true" });
        await createTierListing();
        const plain = await plainListing();
        await createPaidTestAttendee(plain.id, "A", "a@test.com", "pi_a", 300);
        const withoutPlan = await detailReadsOfAttendeesPage();

        const plan = await planListing("Site Plan");
        await createPaidTestAttendee(plan.id, "B", "b@test.com", "pi_b", 300);

        expect(await detailReadsOfAttendeesPage()).toBe(withoutPlan);
        assertStringIncludes(await pageText("/admin/attendees"), PLAN_WARNING);
      });

      test("clears the plan warning on the attendees list once a built site is assigned", async () => {
        using _env = withEnv({ CAN_BUILD_SITES: "true" });
        await createTierListing();
        const plan = await planListing("Site Plan");
        const buyer = await createPaidTestAttendee(
          plan.id,
          "Assigned Buyer",
          "assigned-list@test.com",
          "pi_assigned_list",
          300,
        );
        await insertBuiltSite(
          "Assigned List Site",
          "assigned-list.test",
          "",
          "",
          true,
        );
        const pool = await getAssignableBuiltSites();
        await takePooledSiteForBuyer(pool, buyer.id, [plan.id], plan.id);

        const html = await pageText("/admin/attendees");
        assertStringIncludes(html, "Assigned Buyer");
        assert(!html.includes(PLAN_WARNING));
      });
    });

    describe("GET /admin/listing/:id/attendees lists plan buyers", () => {
      test("reads the payment references once, for one buyer and for many", async () => {
        using _env = withEnv({ CAN_BUILD_SITES: "true" });
        await createTierListing();
        const plan = await planListing("Site Plan");
        await addPlanBuyers(plan.id, "roster", 0, 1);
        const one = await referenceReadsOfRoster(plan.id);
        await addPlanBuyers(plan.id, "roster", 1, 4);
        const many = await referenceReadsOfRoster(plan.id);

        expect([one.reads, many.reads]).toEqual([1, 1]);
        expectIncludesAll(one.text, [
          "1 attendee has warnings about their whole booking",
          PLAN_WARNING,
        ]);
        assertStringIncludes(
          many.text,
          "4 attendees have warnings about their whole booking",
        );
      });
    });
  },
);
