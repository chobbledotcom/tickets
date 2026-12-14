/**
 * Rendering, asset and link tests for the QR scanner admin feature: the
 * scanner page template, the scanner.js bundle, the listing-page link, and
 * the admin guide.
 */

import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import {
  expectHtmlResponse,
  expectIncludesAll,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAttendeeWithToken } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { expectLoginRedirectWithReturn } from "#test-utils/login-redirect.ts";
import { adminGet } from "#test-utils/session.ts";
import { testStatus } from "#test-utils/status-tests.ts";

/** Get scanner page body text for a given listing */
const getScannerBody = async (listingId: number) => {
  const response = await adminGet(`/admin/listing/${listingId}/scanner`);
  return await response.text();
};

/** Create a test listing and return its scanner page body */
const createListingAndGetScannerBody = async () => {
  const listing = await createTestListing({ maxAttendees: 10 });
  const body = await getScannerBody(listing.id);
  return { body, listing };
};

describeWithEnv("QR scanner page, links and guide", { db: true }, () => {
  describe("GET /admin/listing/:id/scanner", () => {
    it("renders scanner page when authenticated", async () => {
      const listing = await createTestListing({ maxAttendees: 10 });
      const response = await adminGet(`/admin/listing/${listing.id}/scanner`);

      await expectHtmlResponse(
        response,
        200,
        "Scanner",
        "scanner-container",
        "scanner-video",
        "scanner-start",
        `data-scan-path="/admin/listing/${listing.id}/scan"`,
        "scanner.js",
        "scanner-confirm",
      );
    });

    it("redirects to the login flow with the page when not authenticated", async () => {
      const listing = await createTestListing({ maxAttendees: 10 });
      const response = await awaitTestRequest(
        `/admin/listing/${listing.id}/scanner`,
      );
      expectLoginRedirectWithReturn(`/admin/listing/${listing.id}/scanner`)(
        response,
      );
    });

    testStatus(404, {
      "returns 404 for non-existent listing": () =>
        adminGet("/admin/listing/99999/scanner"),
    });

    it("includes manual check-in form with combobox", async () => {
      const { body } = await createListingAndGetScannerBody();
      expectIncludesAll(body, [
        "Manual Check-in",
        'id="manual-checkin"',
        'id="ticket-options"',
        'role="listbox"',
        'role="combobox"',
      ]);
    });

    it("lists nobody on the page, and the search finds what each person owes", async () => {
      const { listing } = await createTestAttendeeWithToken(
        "Dave Multi",
        "dave-multi@test.com",
        {},
        3,
      );
      // The page names nobody. A name search answers the people.
      assert(!(await getScannerBody(listing.id)).includes("Dave Multi"));
      const search = await adminGet(
        `/admin/listing/${listing.id}/scan-search?q=dave`,
      );
      expect(await search.json()).toEqual({
        options: [
          {
            attendeeId: expect.any(Number),
            details: [],
            name: "Dave Multi",
            quantity: 3,
          },
        ],
      });
    });
  });

  describe("scanner template", () => {
    it("contains CSRF token in meta tag", async () => {
      const { body } = await createListingAndGetScannerBody();
      assertStringIncludes(body, 'name="csrf-token"');
    });

    it("contains back link to listing page", async () => {
      const { listing, body } = await createListingAndGetScannerBody();
      expectIncludesAll(body, [`/admin/listing/${listing.id}`, listing.name]);
    });
  });

  describe("GET /scanner.js", () => {
    it("serves scanner JavaScript bundle", async () => {
      const response = await awaitTestRequest("/scanner.js");

      expect(response.status).toBe(200);
      assertStringIncludes(
        response.headers.get("content-type") ?? "",
        "application/javascript",
      );
      // The manual check-in rides in the scanner bundle, beside the offline
      // side it searches and queues through, not in admin.js.
      expectIncludesAll(await response.text(), [
        "manual-checkin-input",
        "searchTooShort",
      ]);
    });
  });

  describe("listing page scanner link", () => {
    it("scanner is a top-level tab, not an Actions-tab link", async () => {
      const listing = await createTestListing({ maxAttendees: 10 });
      const scannerHref = `/admin/listing/${listing.id}/scanner`;

      const overview = await adminGet(`/admin/listing/${listing.id}`);
      const overviewBody = await overview.text();
      expectIncludesAll(overviewBody, [scannerHref, "Scanner"]);

      // The tab strip renders on every tab (so the actions page still carries
      // ONE occurrence, the strip link) — but the Actions section's own
      // action-row markup for it must be gone.
      const actions = await adminGet(`/admin/listing/${listing.id}/actions`);
      const actionsBody = await actions.text();
      const occurrences = actionsBody.split(scannerHref).length - 1;
      expect(occurrences).toBe(1);
      assert(
        !actionsBody.includes(
          `<div class="entity-action"><a class="btn secondary" href="${scannerHref}"`,
        ),
      );
    });

    it("scanner tab is hidden for a purchase-only (no check-in) listing", async () => {
      const listing = await createTestListing({
        maxAttendees: 10,
        purchaseOnly: true,
      });
      const response = await adminGet(`/admin/listing/${listing.id}`);
      const body = await response.text();
      assert(!body.includes(`/admin/listing/${listing.id}/scanner`));
    });
  });

  describe("GET /admin/guide", () => {
    it("renders guide page when authenticated", async () => {
      const response = await adminGet("/admin/guide");
      await expectHtmlResponse(
        response,
        200,
        "Guide",
        "QR scanner",
        "How do I use the QR scanner?",
        "stops a double-scan",
      );
    });

    it("redirects to the login flow with the page when not authenticated", async () => {
      const response = await awaitTestRequest("/admin/guide");

      expectLoginRedirectWithReturn("/admin/guide")(response);
    });

    it("documents modifiers and price values", async () => {
      const response = await adminGet("/admin/guide");
      const body = await response.text();

      expectIncludesAll(body, [
        'id="modifiers"',
        "What are modifiers?",
        "Fixed amount",
        "10%",
        "10x",
      ]);
    });

    it("footer contains guide link", async () => {
      const response = await adminGet("/admin/guide");
      const body = await response.text();
      expect(body).toMatch(
        /<a[^>]*\bhref="\/admin\/guide"[^>]*>\s*Guide\s*<\/a>/,
      );
    });
  });
});
