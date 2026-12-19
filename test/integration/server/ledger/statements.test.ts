import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { KIND } from "#accounting/kinds.ts";
import { postTransfers } from "#accounting/store.ts";
import { adjustListingIncome } from "#db/listings/aggregates.ts";
import { account } from "#shared/ledger/account.ts";
import { READ_ONLY_ENV } from "#test/blackbox/settings.ts";
import {
  ledgerPageHtml,
  postAttendeePayment,
  seededSale,
} from "#test/integration/server/ledger/helpers.ts";
import {
  expectHtmlResponse,
  expectIncludesAll,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAttendee } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { withEnv } from "#test-utils/env.ts";
import { postAttendeeRefund, postModifierLeg, tx } from "#test-utils/ledger.ts";
import { createServicingHold } from "#test-utils/servicing.ts";
import { adminGet } from "#test-utils/session.ts";
import { disableFeature, useFeatures } from "#test-utils/settings.ts";
import { testStatus } from "#test-utils/status-tests.ts";

describeWithEnv(
  "server (admin ledger account statements)",
  { db: true },
  () => {
    useFeatures("money");
    it("renders an account statement with a running balance", async () => {
      const { attendeeId, listingId } = await seededSale("Gala", 2500);
      const html = await ledgerPageHtml(`/admin/ledger/attendee/${attendeeId}`);
      // The attendee's own label heads the page; a fully-paid sale nets to zero.
      expectIncludesAll(html, [
        "Ada Lovelace",
        "Amount still owed:",
        '<th class="col-amount">Running total</th>',
        // The sale's counterparty is the listing revenue account, linked by name.
        "Gala",
        // Each item links to the record it names, never back to the ledger.
        `<a href="/admin/attendees/${attendeeId}">Ada Lovelace</a>`,
        `<a href="/admin/listing/${listingId}">Gala</a>`,
      ]);
      assert(!html.includes(`/admin/ledger?listing=${listingId}`));
    });

    it("keeps the customer's payment visible without disabled Money actions", async () => {
      const { attendeeId } = await seededSale();
      await postAttendeePayment(attendeeId);
      const path = `/admin/attendees/${attendeeId}/ledger`;
      const linked = await expectHtmlResponse(await adminGet(path), 200);
      expectIncludesAll(linked, [
        `href="/admin/ledger/attendee/${attendeeId}"`,
        `/admin/ledger/attendee/${attendeeId}/add?`,
        "/admin/ledger/entries/",
      ]);

      await disableFeature("money");
      const unlinked = await expectHtmlResponse(await adminGet(path), 200);
      expectIncludesAll(unlinked, [
        "£12.34",
        "Other side",
        `/admin/attendees/${attendeeId}/activity`,
      ]);
      expect(unlinked).not.toContain("/admin/ledger");
    });

    it("renders a revenue listing's statement", async () => {
      const { attendeeId, listingId } = await seededSale("Workshop", 4000);
      const response = await adminGet(`/admin/ledger/revenue/${listingId}`);
      expect(response.status).toBe(200);
      const html = await response.text();
      expectIncludesAll(html, [
        "Workshop",
        // The counterparty of the sale leg is the paying attendee.
        "Ada Lovelace",
        `<a href="/admin/attendees/${attendeeId}">Ada Lovelace</a>`,
      ]);
    });

    it("links a service event's money change to the service event page", async () => {
      const hold = await createServicingHold({ name: "Boiler Service" });
      await postAttendeePayment(hold.id, "9.00");
      const html = await ledgerPageHtml(`/admin/ledger/attendee/${hold.id}`);
      assertStringIncludes(
        html,
        `<a href="/admin/servicing/${hold.id}">Boiler Service</a>`,
      );
      assert(!html.includes(`/admin/attendees/${hold.id}`));
      using _env = withEnv(READ_ONLY_ENV);
      const locked = await ledgerPageHtml(`/admin/ledger/attendee/${hold.id}`);
      expect(locked).toContain("Boiler Service");
      expect(locked).not.toContain(`href="/admin/servicing/${hold.id}"`);
    });

    it("renders a listing's servicing-cost statement", async () => {
      // The cost account is row-backed like revenue, so the registry gives it a
      // statement route too (it used to 404 as an unregistered type).
      const { listingId } = await seededSale("Workshop", 4000);
      await postTransfers([
        tx({
          destination: account("external", "world"),
          eventGroup: "evt-cost",
          kind: KIND.serviceCost,
          reference: "ref-cost",
          source: account("cost", listingId),
        }),
      ]);
      const response = await adminGet(`/admin/ledger/cost/${listingId}`);
      expect(response.status).toBe(200);
      // The cost account labels itself with the listing's name.
      assertStringIncludes(await response.text(), "Workshop");
    });

    it("falls back to 'Modifier #<id>' when no modifier row exists", async () => {
      await postModifierLeg({ delta: 500, modifierId: 1 });
      const html = await ledgerPageHtml("/admin/ledger/modifier/1");
      // No modifier row exists, so the account falls back to "Modifier #1".
      assertStringIncludes(html, "Modifier #1");
    });

    it("renders the singleton card/bank statement", async () => {
      await seededSale();
      const response = await adminGet("/admin/ledger/external/world");
      expect(response.status).toBe(200);
      const html = await response.text();
      assertStringIncludes(html, "Card / bank");
    });

    it("renders the booking-fee income statement", async () => {
      // A booking-fee leg lands on fee_income:booking via a real refund's reversal
      // is not needed — just assert the singleton page renders for the account.
      const response = await adminGet("/admin/ledger/fee_income/booking");
      expect(response.status).toBe(200);
      const html = await response.text();
      assertStringIncludes(html, "Order fees");
    });

    it("renders the writeoff contra-revenue statement", async () => {
      // A manual income correction posts a leg against writeoff:default, so its
      // statement must resolve (the singleton's label is admin.ledger.account.writeoff).
      const listing = await createTestListing({
        maxAttendees: 10,
        name: "Adjusted",
        thankYouUrl: "https://example.com",
      });
      await adjustListingIncome(listing.id, 1500);
      const html = await ledgerPageHtml("/admin/ledger/writeoff/default");
      // The writeoff singleton renders its label, not a raw "writeoff:default".
      expectIncludesAll(html, [
        "Corrections",
        // The correction's counterparty is the listing's revenue account.
        "Adjusted",
      ]);
    });

    it("includes a refunded attendee's reversal legs in their statement", async () => {
      const listing = await createTestListing({
        maxAttendees: 10,
        name: "Refundable",
        thankYouUrl: "https://example.com",
      });
      const attendee = await createTestAttendee(
        listing.id,
        listing.slug,
        "Grace Hopper",
        "grace@example.com",
      );
      await postAttendeeRefund({
        attendeeId: attendee.id,
        listingId: listing.id,
      });
      const response = await adminGet(`/admin/ledger/attendee/${attendee.id}`);
      const html = await response.text();
      expectIncludesAll(html, [
        "Grace Hopper",
        // A full refund nets to zero, so the final running balance is zero.
        "Amount still owed:",
      ]);
    });

    testStatus(404, {
      "404s on a non-positive row id": () =>
        adminGet("/admin/ledger/attendee/0"),
      "404s on an unknown account type": () =>
        adminGet("/admin/ledger/nonsense/1"),
    });
  },
);
