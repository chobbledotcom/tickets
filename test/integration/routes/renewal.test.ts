import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { FakeTime } from "@std/testing/time";
import { builtSites, insertBuiltSite } from "#features/built-sites/db.ts";
import { handleRequest } from "#routes";
import { bunnyCdnApi } from "#shared/bunny/cdn.ts";
import { addMonthsIso } from "#shared/dates/index.ts";
import { postExpectingNoCheckout } from "#test/integration/routes/_shared-checkout.ts";
import {
  expectHtmlResponse,
  expectIncludesAll,
} from "#test-utils/assertions.ts";
import { stubCheckout } from "#test-utils/checkout.ts";
import { extractCsrfToken } from "#test-utils/csrf.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { provisionTestBuiltSite } from "#test-utils/db-helpers/built-sites.ts";
import {
  createTestListing,
  deactivateTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { withEnv } from "#test-utils/env.ts";
import { mockFormRequest, mockRequest } from "#test-utils/request.ts";
import { setupStripe } from "#test-utils/settings.ts";

const setupRenewalSite = async () => {
  await insertBuiltSite(
    "Renewal Test Site",
    "renewal.b-cdn.net",
    "",
    "",
    false,
    "7101",
  );
  const sites = await builtSites.getAll();
  const site = sites.find((s) => s.name === "Renewal Test Site")!;
  const { token } = await provisionTestBuiltSite(site.id, {
    // A deadline in the far future keeps the renewal stacking on the site's
    // own date, not on the clock the test runs under.
    readOnlyFrom: "2030-01-01T00:00:00Z",
  });
  return { site, token };
};

describeWithEnv("routes > renewal", { db: true }, () => {
  /** Create a single qualifying renewal tier listing + provisioned renewal
   *  site, then GET `/renew/?t=…`. Collapses the repeated fixture (hidden,
   *  monthly, purchase-only, £5 listing) + `setupRenewalSite` + `mockRequest`
   *  scaffold shared by the noindex, terms, and deadline tests. */
  const visitRenewalPicker = async (): Promise<{
    response: Response;
    token: string;
  }> => {
    await createTestListing({
      hidden: true,
      monthsPerUnit: 1,
      purchaseOnly: true,
      unitPrice: 500,
    });
    const { token } = await setupRenewalSite();
    const response = await handleRequest(
      mockRequest(`/renew/?t=${encodeURIComponent(token)}`),
    );
    return { response, token };
  };

  for (const method of ["GET", "POST"]) {
    it(`${method} shows the unavailable page without a qualifying tier`, async () => {
      const { token } = await setupRenewalSite();
      const url = `/renew/?t=${encodeURIComponent(token)}`;
      const request =
        method === "POST" ? mockFormRequest(url, {}) : mockRequest(url);
      const response = await handleRequest(request);
      expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      const html = await expectHtmlResponse(
        response,
        503,
        "Renewal Unavailable",
        "no longer valid",
      );
      assert(!html.includes(`name="quantity`));
    });
  }

  describe("GET /renew/", () => {
    it("keeps the picker open after the cutoff but not during an update", async () => {
      const { response, token } = await visitRenewalPicker();
      const path = `/renew/?t=${encodeURIComponent(token)}`;
      const form = `action="${path}"`;
      expect(await response.text()).toContain(form);
      using _cutoff = withEnv({ READ_ONLY_FROM: "2000-01-01" });
      const expired = await handleRequest(mockRequest(path));
      expect(await expired.text()).toContain(form);
      using _update = withEnv({ UPDATE_IN_PROGRESS: "1" });
      const blocked = await handleRequest(mockRequest(path));
      expect(blocked.status).toBe(200);
      expect(await blocked.text()).not.toContain("data-ticket-order");
    });

    it("renders renewal picker with every qualifying tier listing", async () => {
      const monthly = await createTestListing({
        hidden: true,
        maxAttendees: 100,
        monthsPerUnit: 1,
        name: "Monthly tier",
        purchaseOnly: true,
        unitPrice: 500,
      });
      const annual = await createTestListing({
        hidden: true,
        maxAttendees: 100,
        monthsPerUnit: 12,
        name: "Annual tier",
        purchaseOnly: true,
        unitPrice: 5000,
      });
      const { token } = await setupRenewalSite();

      const response = await handleRequest(
        mockRequest(`/renew/?t=${encodeURIComponent(token)}`),
      );
      const html = await expectHtmlResponse(
        response,
        200,
        "Renew Renewal Test Site",
      );
      // Both tiers must appear as separately-selectable picker rows.
      expectIncludesAll(html, [
        `quantity${monthly.id}`,
        `quantity${annual.id}`,
        "Monthly tier",
        "Annual tier",
        // Counts price months per unit, not tickets.
        '<option value="1">1 month</option>',
        '<option value="1">12 months</option>',
        // The form posts back to /renew/?t=… so the token survives submission.
        `/renew/?t=${encodeURIComponent(token)}`,
        "csrfToken",
      ]);
    });

    it("does not show terms and conditions or agreement checkbox", async () => {
      const { response } = await visitRenewalPicker();
      const html = await response.text();
      assert(!html.includes("agreeTerms"));
      assert(!html.includes("terms-agree"));
    });

    it("marks renewal picker as noindex", async () => {
      const { response } = await visitRenewalPicker();
      expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      expect(response.headers.has("x-robots-noindex")).toBe(false);
    });

    it("shows the current deadline in the page", async () => {
      const { response } = await visitRenewalPicker();
      const html = await response.text();
      assertStringIncludes(html, "Tuesday 1 January 2030");
    });

    it("omits the 'current deadline' wording when no deadline is set", async () => {
      await createTestListing({
        hidden: true,
        monthsPerUnit: 1,
        purchaseOnly: true,
        unitPrice: 500,
      });
      // A provisioned site whose readOnlyFrom was never populated (e.g. CDN
      // push failed during initial provisioning) still renders a usable picker.
      await insertBuiltSite("No Deadline Site", "nd.b-cdn.net");
      const sites = await builtSites.getAll();
      const site = sites.find((s) => s.name === "No Deadline Site")!;
      const { token } = await provisionTestBuiltSite(site.id, {
        readOnlyFrom: "",
      });

      const response = await handleRequest(
        mockRequest(`/renew/?t=${encodeURIComponent(token)}`),
      );
      const html = await response.text();
      assertStringIncludes(html, "Pick a tier and quantity below");
      assert(!html.includes("Current deadline:"));
    });

    it("renders the postcode search for an address-collecting tier", async () => {
      // The renewal picker is the same booking form, so a tier that collects
      // an address gets the address-lookup panel too — and its settings must
      // be declared in the /renew preload bundle for this render to pass the
      // settings-read audit.
      await createTestListing({
        fields: "address",
        hidden: true,
        monthsPerUnit: 1,
        purchaseOnly: true,
        unitPrice: 500,
      });
      const { token } = await setupRenewalSite();
      const { settings } = await import("#db/settings.ts");
      await settings.update.addressLookup.provider("easypostcodes");
      await settings.update.addressLookup.apiKey("test-key");

      const response = await handleRequest(
        mockRequest(`/renew/?t=${encodeURIComponent(token)}`),
      );

      const html = await response.text();
      expect(response.status).toBe(200);
      assertStringIncludes(html, "data-address-lookup");
    });

    it("returns 404 for unknown token", async () => {
      const response = await handleRequest(
        mockRequest("/renew/?t=unknown-token"),
      );
      expect(response.status).toBe(404);
    });

    it("returns 404 when token is missing", async () => {
      const response = await handleRequest(mockRequest("/renew/"));
      expect(response.status).toBe(404);
    });

    it("excludes inactive tier listings from the picker", async () => {
      const active = await createTestListing({
        hidden: true,
        monthsPerUnit: 1,
        name: "Active tier",
        purchaseOnly: true,
        unitPrice: 500,
      });
      const stale = await createTestListing({
        hidden: true,
        monthsPerUnit: 1,
        name: "Stale tier",
        purchaseOnly: true,
        unitPrice: 700,
      });
      await deactivateTestListing(stale.id);
      const { token } = await setupRenewalSite();

      const response = await handleRequest(
        mockRequest(`/renew/?t=${encodeURIComponent(token)}`),
      );
      const html = await response.text();
      assertStringIncludes(html, `quantity${active.id}`);
      assert(!html.includes(`quantity${stale.id}`));
    });
  });

  describe("POST /renew/", () => {
    it("creates checkout session for the chosen tier with siteToken in intent", async () => {
      await setupStripe();
      const tier = await createTestListing({
        hidden: true,
        maxAttendees: 100,
        maxQuantity: 12,
        monthsPerUnit: 1,
        purchaseOnly: true,
        unitPrice: 500,
      });
      const { token } = await setupRenewalSite();

      const getResponse = await handleRequest(
        mockRequest(`/renew/?t=${encodeURIComponent(token)}`),
      );
      const csrf = extractCsrfToken(await getResponse.text())!;

      const { checkout, getCaptured } = stubCheckout("cs_renew_test");
      using _checkout = checkout;

      const response = await handleRequest(
        mockFormRequest(`/renew/?t=${encodeURIComponent(token)}`, {
          csrfToken: csrf,
          email: "renew@example.com",
          name: "Renewer",
          [`quantity${tier.id}`]: "3",
        }),
      );
      expect(response.status).toBe(302);

      const intent = getCaptured()!;
      expect(intent.siteToken).toBe(token);
      expect(intent.items).toHaveLength(1);
      expect(intent.items[0]!.listingId).toBe(tier.id);
      expect(intent.items[0]!.quantity).toBe(3);
      expect(intent.items[0]!.unitPrice).toBe(500);
    });

    it("creates a multi-item checkout when more than one tier is selected", async () => {
      await setupStripe();
      const monthly = await createTestListing({
        hidden: true,
        maxAttendees: 100,
        maxQuantity: 12,
        monthsPerUnit: 1,
        purchaseOnly: true,
        unitPrice: 500,
      });
      const annual = await createTestListing({
        hidden: true,
        maxAttendees: 100,
        maxQuantity: 12,
        monthsPerUnit: 12,
        purchaseOnly: true,
        unitPrice: 5000,
      });
      const { token } = await setupRenewalSite();

      const csrf = extractCsrfToken(
        await (
          await handleRequest(
            mockRequest(`/renew/?t=${encodeURIComponent(token)}`),
          )
        ).text(),
      )!;

      const { checkout, getCaptured } = stubCheckout("cs_multi");
      using _checkout = checkout;

      await handleRequest(
        mockFormRequest(`/renew/?t=${encodeURIComponent(token)}`, {
          csrfToken: csrf,
          email: "renew@example.com",
          name: "Renewer",
          [`quantity${monthly.id}`]: "2",
          [`quantity${annual.id}`]: "1",
        }),
      );
      const intent = getCaptured()!;
      expect(intent.siteToken).toBe(token);
      const ids = intent.items.map((i) => i.listingId).sort();
      expect(ids).toEqual([monthly.id, annual.id].sort());
    });

    it("free renewal tier still applies the site renewal", async () => {
      // Renewal extends max(now, the seeded deadline). Freeze the clock
      // before that deadline, or a wall clock past it moves the base to now.
      using _time = new FakeTime(new Date("2026-08-01T00:00:00.000Z"));
      const tier = await createTestListing({
        hidden: true,
        maxAttendees: 100,
        maxQuantity: 12,
        monthsPerUnit: 1,
        purchaseOnly: true,
        unitPrice: 0,
      });
      const { site, token } = await setupRenewalSite();

      const csrf = extractCsrfToken(
        await (
          await handleRequest(
            mockRequest(`/renew/?t=${encodeURIComponent(token)}`),
          )
        ).text(),
      )!;

      using secretStub = stub(bunnyCdnApi, "setEdgeScriptSecret", () =>
        Promise.resolve({ ok: true as const }),
      );
      const response = await handleRequest(
        mockFormRequest(`/renew/?t=${encodeURIComponent(token)}`, {
          csrfToken: csrf,
          email: "renew@example.com",
          name: "Renewer",
          [`quantity${tier.id}`]: "2",
        }),
      );
      expect(response.status).toBe(302);

      const updated = (await builtSites.getAll()).find(
        (s) => s.id === site.id,
      )!;
      expect(updated.readOnlyFrom).toBe(
        addMonthsIso("2030-01-01T00:00:00Z", 2),
      );
      const readOnlyCalls = secretStub.calls.filter(
        (c) => c.args[1] === "READ_ONLY_FROM",
      );
      expect(readOnlyCalls).toHaveLength(1);
    });

    it("redirects (no checkout) when CSRF token is missing", async () => {
      const tier = await createTestListing({
        hidden: true,
        maxAttendees: 100,
        monthsPerUnit: 1,
        purchaseOnly: true,
        unitPrice: 500,
      });
      const { token } = await setupRenewalSite();

      const { response, checkoutCalls } = await postExpectingNoCheckout(
        mockFormRequest(`/renew/?t=${encodeURIComponent(token)}`, {
          email: "renew@example.com",
          name: "Renewer",
          [`quantity${tier.id}`]: "1",
        }),
      );
      // Standard ticket-form behavior: missing CSRF → redirect back to the
      // form (no payment session created).
      expect(response.status).toBe(302);
      expect(checkoutCalls).toBe(0);
    });
  });
});
