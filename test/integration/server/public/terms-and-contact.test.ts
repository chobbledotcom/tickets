import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import { handleRequest } from "#routes";
import { feedDiscoveryTag } from "#templates/public/shared.tsx";
import { assertPublicHtml } from "#test-utils/assertions/html.ts";
import { expectRedirect } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { mockFormRequest, mockRequest } from "#test-utils/request.ts";
import { enablePublicSite } from "#test-utils/settings.ts";

describeWithEnv(
  "server public > terms and contact pages",
  { db: true, triggers: true },
  () => {
    describe("GET /terms", () => {
      it("redirects to admin when public site is disabled", async () => {
        const response = await handleRequest(mockRequest("/terms"));
        expectRedirect(response, /^\/admin\/login$/);
      });

      it("shows terms page when enabled", async () => {
        await enablePublicSite();
        await settings.update.terms("Our terms and conditions.");
        const html = await assertPublicHtml(
          "/terms",
          "Our terms and conditions.",
          "T&amp;Cs",
        );
        // The login footer is a homepage-only affordance (#69).
        assert(!html.includes('href="/admin/login"'));
      });

      it("returns 404 when terms not configured", async () => {
        await enablePublicSite();
        const response = await handleRequest(mockRequest("/terms"));
        expect(response.status).toBe(404);
      });

      it("includes RSS and ICS feed discovery tags", async () => {
        await enablePublicSite();
        await settings.update.terms("Some terms");
        await assertPublicHtml(
          "/terms",
          feedDiscoveryTag(
            "application/rss+xml",
            "terms.listings",
            "/feeds/listings.rss",
          ),
          feedDiscoveryTag(
            "text/calendar",
            "terms.listings",
            "/feeds/listings.ics",
          ),
        );
      });
    });

    describe("GET /contact", () => {
      it("redirects to admin when public site is disabled", async () => {
        const response = await handleRequest(mockRequest("/contact"));
        expectRedirect(response, /^\/admin\/login$/);
      });

      it("shows contact page when enabled", async () => {
        await enablePublicSite();
        await settings.update.contactPageText("Get in touch with us");
        const html = await assertPublicHtml(
          "/contact",
          "Get in touch with us",
          "Contact",
        );
        // The login footer is a homepage-only affordance (#69).
        assert(!html.includes('href="/admin/login"'));
      });

      it("returns 404 when contact text not configured", async () => {
        await enablePublicSite();
        const response = await handleRequest(mockRequest("/contact"));
        expect(response.status).toBe(404);
      });

      it("renders markdown paragraphs in contact text", async () => {
        await enablePublicSite();
        await settings.update.contactPageText(
          "Phone: 123\n\nAddress: 1 High Street",
        );
        await assertPublicHtml(
          "/contact",
          "<p>Phone: 123</p>",
          "<p>Address: 1 High Street</p>",
        );
      });

      it("returns 404 for non-GET requests to /contact", async () => {
        const response = await handleRequest(
          mockFormRequest("/contact", { name: "Test" }),
        );
        expect(response.status).toBe(404);
      });

      it("includes RSS and ICS feed discovery tags", async () => {
        await enablePublicSite();
        await settings.update.contactPageText("Contact us");
        await assertPublicHtml(
          "/contact",
          feedDiscoveryTag(
            "application/rss+xml",
            "terms.listings",
            "/feeds/listings.rss",
          ),
          feedDiscoveryTag(
            "text/calendar",
            "terms.listings",
            "/feeds/listings.ics",
          ),
        );
      });
    });

    describe("non-GET/POST requests to public pages", () => {
      it("returns 404 for POST to /terms", async () => {
        const response = await handleRequest(
          mockFormRequest("/terms", { name: "Test" }),
        );
        expect(response.status).toBe(404);
      });

      it("returns 404 for PUT to /listings", async () => {
        const response = await handleRequest(
          mockRequest("/listings", { method: "PUT" }),
        );
        expect(response.status).toBe(404);
      });
    });
  },
);
