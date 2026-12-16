import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import { handleRequest } from "#routes";
import { feedDiscoveryTag } from "#templates/public/shared.tsx";
import { assertPublicHtml } from "#test-utils/assertions/html.ts";
import { expectRedirect } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { mockRequest } from "#test-utils/request.ts";
import { enablePublicSite } from "#test-utils/settings.ts";

describeWithEnv("server public > home", { db: true, triggers: true }, () => {
  describe("GET /", () => {
    it("redirects to admin when public site is disabled", async () => {
      const response = await handleRequest(mockRequest("/"));
      expectRedirect(response, /^\/admin\/login$/);
    });

    it("shows public homepage when enabled", async () => {
      await enablePublicSite();
      await assertPublicHtml("/", "Home", "/admin/login");
    });

    it("puts website title in the homepage title without a site-name heading", async () => {
      await enablePublicSite();
      await settings.update.websiteTitle("My Cool Site");
      const html = await assertPublicHtml("/", "<title>My Cool Site</title>");
      expect(html).not.toContain("<h1>My Cool Site</h1>");
    });

    it("shows homepage text when configured", async () => {
      await enablePublicSite();
      await settings.update.homepageText("Welcome to our listings!");
      await assertPublicHtml("/", "Welcome to our listings!");
    });

    it("shows no content message when homepage text not set", async () => {
      await enablePublicSite();
      await assertPublicHtml("/", "No content.");
    });

    it("shows public nav links", async () => {
      await enablePublicSite();
      await settings.update.terms("Some terms");
      await settings.update.contactPageText("Contact us");
      await assertPublicHtml(
        "/",
        'href="/"',
        'href="/listings"',
        'href="/terms"',
        'href="/contact"',
      );
    });

    it("hides terms and contact nav links when pages are empty", async () => {
      await enablePublicSite();
      const html = await assertPublicHtml("/", 'href="/"', 'href="/listings"');
      assert(!html.includes('href="/terms"'));
      assert(!html.includes('href="/contact"'));
    });

    it("shows login link styled as footer", async () => {
      await enablePublicSite();
      await assertPublicHtml(
        "/",
        'class="homepage-footer"',
        'href="/admin/login"',
        "Login",
      );
    });

    it("returns 404 for non-GET requests to /", async () => {
      const response = await handleRequest(mockRequest("/", { method: "PUT" }));
      expect(response.status).toBe(404);
    });

    it("redirects legacy /events to listings when public site is enabled", async () => {
      await enablePublicSite();
      const response = await handleRequest(mockRequest("/events"));
      expectRedirect(response, /^\/listings$/);
    });

    it("does not redirect legacy /events when public site is disabled", async () => {
      const response = await handleRequest(mockRequest("/events"));
      expect(response.status).toBe(404);
    });

    it("renders markdown paragraphs in homepage text", async () => {
      await enablePublicSite();
      await settings.update.homepageText("Line one\n\nLine two");
      await assertPublicHtml("/", "<p>Line one</p>", "<p>Line two</p>");
    });

    it("includes RSS and ICS feed discovery tags", async () => {
      await enablePublicSite();
      await assertPublicHtml(
        "/",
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
});
