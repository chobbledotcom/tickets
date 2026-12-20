import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import { handleRequest } from "#routes";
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

      it("returns 404 if the contact form is off", async () => {
        const response = await handleRequest(
          mockFormRequest("/contact", { name: "Test" }),
        );
        expect(response.status).toBe(404);
      });
    });

    describe("non-GET/POST requests to public pages", () => {
      it("rejects POST to /terms with the allowed method", async () => {
        const response = await handleRequest(
          mockFormRequest("/terms", { name: "Test" }),
        );
        expect(response.status).toBe(405);
        expect(response.headers.get("allow")).toBe("GET");
      });

      it("rejects PUT to /listings with the allowed method", async () => {
        const response = await handleRequest(
          mockRequest("/listings", { method: "PUT" }),
        );
        expect(response.status).toBe(405);
        expect(response.headers.get("allow")).toBe("GET");
      });
    });
  },
);
