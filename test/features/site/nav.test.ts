import { assert, assertStringIncludes } from "@std/assert";
import { describe, it } from "@std/testing/bdd";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminGet, testCookie } from "#test-utils/session.ts";
import { enablePublicSite } from "#test-utils/settings.ts";

describeWithEnv("server (admin site nav)", { db: true }, () => {
  describe("site subnav", () => {
    /** Fetch a site admin page and assert it contains subnav links */
    const expectSubnav = async (path: string) => {
      await enablePublicSite();
      const response = await awaitTestRequest(path, {
        cookie: await testCookie(),
      });
      const html = await response.text();
      expectIncludesAll(html, [
        'href="/admin/site"',
        'href="/admin/site/listings"',
        'href="/admin/site/contact"',
        'href="/admin/site/order"',
        "Homepage",
        "Listings",
        "Contact",
        "Order",
      ]);
    };

    it("homepage shows subnav with Homepage, Contact and Order links", async () => {
      await expectSubnav("/admin/site");
    });

    it("contact page shows subnav with Homepage, Contact and Order links", async () => {
      await expectSubnav("/admin/site/contact");
    });

    it("order page shows subnav with Homepage, Contact and Order links", async () => {
      await expectSubnav("/admin/site/order");
    });
  });

  describe("admin nav", () => {
    it("shows Site link when public site is enabled", async () => {
      await enablePublicSite();
      const response = await adminGet("/admin/site");
      const html = await response.text();
      assertStringIncludes(html, 'href="/admin/site"');
    });

    it("shows the reviews editor while reviews are off", async () => {
      await enablePublicSite();
      const html = await (await adminGet("/admin/site")).text();
      expectIncludesAll(html, ['href="/admin/site/reviews"', ">Reviews<"]);
    });

    it("hides Site link when public site is disabled", async () => {
      const response = await adminGet("/admin/settings");
      const html = await response.text();
      assert(!html.includes('href="/admin/site"'));
    });
  });
});
