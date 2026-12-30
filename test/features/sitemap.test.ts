/** The /sitemap.xml document: which public URLs it lists and when it says
 * nothing. Served from the static table, so the handler reads its own
 * settings, exactly like /robots.txt. */

import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { hmacHash } from "#crypto/hashing.ts";
import { executeWithoutCacheInvalidation } from "#db/client.ts";
import { listingChildren } from "#db/listing-parents.ts";
import {
  invalidateListingsCache,
  updateListing,
} from "#db/listings/records.ts";
import { settings } from "#db/settings.ts";
import { sql } from "#db/sql.ts";
import { handleSitemapXml } from "#features/public/sitemap.ts";
import { handleRequest } from "#routes";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import {
  createTestNewsPost,
  createTestSitePage,
} from "#test-utils/db-helpers/misc.ts";
import { soldOutParentInGroup } from "#test-utils/parents.ts";
import { measureWarmRequest } from "#test-utils/record-queries.ts";
import { mockRequest } from "#test-utils/request.ts";
import { adminFormPost } from "#test-utils/session.ts";
import { disablePublicSite, enablePublicSite } from "#test-utils/settings.ts";

describeWithEnv("server public > sitemap.xml", { db: true }, () => {
  it("answers 404 from a site before setup", async () => {
    // A site before setup has no settings table, so the feature cannot be
    // on. The document answers 404 instead of an error, like robots.txt.
    await enablePublicSite();
    await executeWithoutCacheInvalidation(sql`DROP TABLE settings`);
    const conditional = { headers: { "if-none-match": "*" } };
    for (const options of [{}, conditional]) {
      const request = mockRequest("/sitemap.xml", options);
      const response = await handleRequest(request);
      expect(response.status).toBe(404);
      expect(response.headers.get("etag")).toBeNull();
    }
  });

  it("rethrows a settings failure that is not a missing table", async () => {
    using _stub = stub(settings, "loadKeys", () =>
      Promise.reject(new Error("database unreachable")),
    );
    await expect(handleSitemapXml(mockRequest("/sitemap.xml"))).rejects.toThrow(
      "database unreachable",
    );
  });

  it("answers 404 while the public site is off", async () => {
    await disablePublicSite();
    const response = await handleRequest(mockRequest("/sitemap.xml"));
    expect(response.status).toBe(404);
  });

  it("lists the site's public pages, listings and groups", async () => {
    await enablePublicSite();
    try {
      const group = await createTestGroup({ name: "Package Deal" });
      const listing = await createTestListing({
        groupIds: [group.id],
        name: "Concert Tickets",
      });
      await createTestListing({ hidden: true, name: "Hidden Concert" });
      await createTestGroup({ hidden: true, name: "Secret Bundle" });
      await createTestSitePage("plans");
      const post = await createTestNewsPost("Festival News");

      const response = await handleRequest(mockRequest("/sitemap.xml"));
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/xml");
      const xml = await response.text();
      expectIncludesAll(xml, [
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
        "<loc>https://localhost/</loc>",
        "<loc>https://localhost/listings</loc>",
        "<loc>https://localhost/news</loc>",
        "<loc>https://localhost/page/plans</loc>",
        `<loc>https://localhost/news/${post.slug}</loc>`,
        `<loc>https://localhost/ticket/${listing.slug}</loc>`,
        `<loc>https://localhost/ticket/${group.slug}</loc>`,
      ]);
      // A hidden listing or group is not on the public site, so the sitemap
      // does not name it. No admin path belongs in a public document either.
      assert(!xml.includes("hidden-concert"));
      assert(!xml.includes("secret-bundle"));
      assert(!xml.includes("/admin"));
    } finally {
      await disablePublicSite();
    }
  });

  it("reads the package links with the public pages and news", async () => {
    await enablePublicSite();
    await settings.update.reviewsEnabled(true);
    const group = await createTestGroup({
      isPackage: true,
      name: "Camp Bundle",
      slug: "camp-bundle",
    });
    const member = await createTestListing({ groupId: group.id, name: "Tent" });
    await createTestSitePage("plans");
    const post = await createTestNewsPost("Festival News");
    const read = async () =>
      (await handleRequest(mockRequest("/sitemap.xml"))).text();
    const { calls, result } = await measureWarmRequest(read, read);
    expectIncludesAll(result, [
      "/page/plans",
      `/news/${post.slug}`,
      `/ticket/${group.slug}`,
      `/ticket/${member.slug}`,
    ]);
    expect(result).not.toContain("/reviews");
    expect(calls).toBeLessThanOrEqual(3);
  });

  it("lists a content page only while it is not hidden", async () => {
    await enablePublicSite();
    try {
      const visible = await createTestSitePage("season-guide");
      const hidden = await createTestSitePage("staff-notes", { hidden: true });

      const xml = await (
        await handleRequest(mockRequest("/sitemap.xml"))
      ).text();
      // A hidden page keeps its direct link, but it is not a public URL the
      // site advertises, so the document names only the visible page.
      assertStringIncludes(
        xml,
        `<loc>https://localhost/page/${visible.slug}</loc>`,
      );
      assert(!xml.includes(hidden.slug));
    } finally {
      await disablePublicSite();
    }
  });

  it("lists a fixed page only when its handler serves it", async () => {
    await enablePublicSite();
    try {
      // With no terms text, no contact content, the order page off, and no
      // news posts, each of those pages answers 404, so the sitemap names
      // none of them. Home and /listings always serve behind the gate.
      const empty = await (
        await handleRequest(mockRequest("/sitemap.xml"))
      ).text();
      expectIncludesAll(empty, [
        "<loc>https://localhost/</loc>",
        "<loc>https://localhost/listings</loc>",
      ]);
      assert(!empty.includes("<loc>https://localhost/terms</loc>"));
      assert(!empty.includes("<loc>https://localhost/contact</loc>"));
      assert(!empty.includes("<loc>https://localhost/order</loc>"));
      assert(!empty.includes("<loc>https://localhost/news</loc>"));
      assert(!empty.includes("<loc>https://localhost/reviews</loc>"));

      // Give every page what its handler requires, and the document lists it.
      await settings.update.orderEnabled(true);
      await settings.update.terms("Be kind to the venue.");
      await settings.update.contactPageText("Write to us at the desk.");
      await createTestNewsPost("Opening Week");
      await settings.update.reviewsEnabled(true);
      await adminFormPost("/admin/site/reviews", {
        date: "2026-11-24",
        name: "Sample customer",
        rating: "5",
        text: "A test review.",
        url: "https://example.com/reviews/sample",
      });
      const served = await (
        await handleRequest(mockRequest("/sitemap.xml"))
      ).text();
      expectIncludesAll(served, [
        "<loc>https://localhost/terms</loc>",
        "<loc>https://localhost/contact</loc>",
        "<loc>https://localhost/order</loc>",
        "<loc>https://localhost/news</loc>",
        "<loc>https://localhost/reviews</loc>",
      ]);
    } finally {
      await settings.update.orderEnabled(false);
      await settings.update.terms("");
      await settings.update.contactPageText("");
      await settings.update.reviewsEnabled(false);
      await disablePublicSite();
    }
  });

  it("lists a listing only when its /ticket page would serve it", async () => {
    await enablePublicSite();
    try {
      const parent = await createTestListing({ name: "Parent Deal" });
      const child = await createTestListing({ name: "Child Seat" });
      await listingChildren.setIds(parent.id, [child.id]);
      await createTestListing({ active: false, name: "Paused Concert" });

      const xml = await (
        await handleRequest(mockRequest("/sitemap.xml"))
      ).text();
      // A child that sells only through its parent has no /ticket page of
      // its own, and a paused listing answers 404. The parent stays in.
      assert(!xml.includes(child.slug));
      assert(!xml.includes("paused-concert"));
      assertStringIncludes(
        xml,
        `<loc>https://localhost/ticket/${parent.slug}</loc>`,
      );
    } finally {
      await disablePublicSite();
    }
  });

  it("lists a group only when its page still offers a booking", async () => {
    await enablePublicSite();
    try {
      await createTestGroup({ name: "Members Only Club" });

      // No member, no bookable page, so the group is out.
      const xml = await (
        await handleRequest(mockRequest("/sitemap.xml"))
      ).text();
      assert(!xml.includes("members-only-club"));
    } finally {
      await disablePublicSite();
    }
  });

  it("names a regular group whose sole member is a sold-out parent", async () => {
    await enablePublicSite();
    try {
      const { group } = await soldOutParentInGroup("Sold-out parent group");

      // The regular group's page serves: it renders its sold-out member.
      const page = await handleRequest(mockRequest(`/ticket/${group.slug}`));
      expect(page.status).toBe(200);

      const xml = await (
        await handleRequest(mockRequest("/sitemap.xml"))
      ).text();
      assertStringIncludes(
        xml,
        `<loc>https://localhost/ticket/${group.slug}</loc>`,
      );
    } finally {
      await disablePublicSite();
    }
  });

  it("names no listing or group whose slug the route rejects", async () => {
    await enablePublicSite();
    try {
      // The edit form refuses an unroutable slug, so the listing write goes
      // to the stored row: the malleable-data case the filter exists for.
      const rejected = await createTestListing({ name: "Ampersand Deal" });
      await updateListing(rejected.id, {
        slug: "plans&pricing",
        slugIndex: await hmacHash("plans&pricing"),
      });
      // A group enters the document only when a member makes its page
      // bookable, so each group under test carries one.
      const odd = await createTestGroup({
        name: "Odd Bundle",
        slug: "plans&pricing",
      });
      await createTestListing({ groupIds: [odd.id], name: "Odd Member" });
      const plain = await createTestListing({ name: "Plain Deal" });
      const plainGroup = await createTestGroup({ name: "Plain Bundle" });
      await createTestListing({
        groupIds: [plainGroup.id],
        name: "Plain Member",
      });

      const xml = await (
        await handleRequest(mockRequest("/sitemap.xml"))
      ).text();
      // The route's slug pattern rejects the ampersand, so those /ticket
      // pages answer 404 and stay out. A normal slug stays in.
      assert(
        !xml.includes("<loc>https://localhost/ticket/plans&pricing</loc>"),
      );
      assert(
        !xml.includes("<loc>https://localhost/ticket/plans&amp;pricing</loc>"),
      );
      expectIncludesAll(xml, [
        `<loc>https://localhost/ticket/${plain.slug}</loc>`,
        `<loc>https://localhost/ticket/${plainGroup.slug}</loc>`,
      ]);
    } finally {
      await disablePublicSite();
    }
  });

  it("a cold read applies the inherited hidden flag", async () => {
    await enablePublicSite();
    try {
      const listing = await createTestListing({
        hidden: false,
        name: "Inherits Secret",
        useDefaults: true,
      });
      await settings.update.listingDefaults({ hidden: true });
      // A fresh isolate holds neither the settings snapshot nor a decrypted
      // catalog; drop both, so the handler's own load decides.
      settings.invalidateCache();
      invalidateListingsCache();
      const xml = await (
        await handleRequest(mockRequest("/sitemap.xml"))
      ).text();
      assert(!xml.includes(listing.slug));
    } finally {
      await settings.update.listingDefaults({});
      await disablePublicSite();
    }
  });

  it("names no lastmod, because no public page kind carries a true one", async () => {
    await enablePublicSite();
    try {
      await createTestListing({ name: "Dated Listing" });
      const response = await handleRequest(mockRequest("/sitemap.xml"));
      expect(response.status).toBe(200);
      assert(!(await response.text()).includes("<lastmod>"));
    } finally {
      await disablePublicSite();
    }
  });

  it("names no page whose slug the route rejects", async () => {
    await enablePublicSite();
    try {
      await createTestSitePage("plans&pricing");
      const response = await handleRequest(mockRequest("/sitemap.xml"));
      const xml = await response.text();
      // The public route's slug pattern rejects the ampersand, so the page
      // answers 404 and the document names no URL for it.
      assert(!xml.includes("plans&amp;pricing"));
      assert(!xml.includes("plans&pricing"));
    } finally {
      await disablePublicSite();
    }
  });

  it("names no page whose stored slug ends in a line terminator", async () => {
    await enablePublicSite();
    try {
      await createTestSitePage("latest\n");
      const response = await handleRequest(mockRequest("/sitemap.xml"));
      const xml = await response.text();
      // URL parsing drops the trailing newline, so the served page and its
      // stored slug no longer match: the document names no URL for it.
      assert(!xml.includes("page/latest"));
    } finally {
      await disablePublicSite();
    }
  });

  it("names the configured domain over the request's host", async () => {
    await enablePublicSite();
    try {
      await settings.update.customDomain("custom.example");
      await settings.update.customDomainLastValidated();
      const response = await handleRequest(mockRequest("/sitemap.xml"));
      assertStringIncludes(
        await response.text(),
        "<loc>https://custom.example/</loc>",
      );
    } finally {
      await settings.update.customDomain("");
      await disablePublicSite();
    }
  });
});
