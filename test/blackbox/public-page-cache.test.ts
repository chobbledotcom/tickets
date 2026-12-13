import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { inProcess } from "#test/blackbox/driver.ts";
import { enablePublicOrder } from "#test/features/public/order/helpers.ts";
import { getHeader } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import {
  createTestNewsPost,
  createTestSitePage,
} from "#test-utils/db-helpers/misc.ts";
import { recordQueries } from "#test-utils/record-queries.ts";
import {
  activateContactForm,
  disablePublicSite,
  enablePublicSite,
} from "#test-utils/settings.ts";

const browse = (path: string, headers: HeadersInit = {}): Promise<Response> =>
  inProcess(new Request(`https://shop.example${path}`, { headers }));

describeWithEnv("public page revalidation", { db: true }, () => {
  it("revalidates the sitemap from one database read without rebuilding it", async () => {
    await enablePublicSite();
    const first = await browse("/sitemap.xml");
    expect(await first.text()).toContain("<urlset");
    const tag = getHeader(first, "etag");
    const queries: string[] = [];
    const restore = recordQueries(queries);
    try {
      const unchanged = await browse("/sitemap.xml", { "if-none-match": tag });
      expect(unchanged.status).toBe(304);
      expect(await unchanged.text()).toBe("");
      expect(getHeader(unchanged, "etag")).toBe(tag);
      expect(queries).toHaveLength(1);
    } finally {
      restore();
    }
    const existing = await browse("/sitemap.xml", { "if-none-match": "*" });
    expect(existing.status).toBe(304);
    expect(getHeader(existing, "etag")).toBe(tag);
  });

  it("refreshes public content after a news write without a settings change", async () => {
    await enablePublicSite();
    await createTestNewsPost("Opening night");
    const first = await browse("/feeds/news.rss");
    expect(await first.text()).toContain("Opening night");
    const tag = getHeader(first, "etag");
    await createTestNewsPost("Second show");
    const updated = await browse("/feeds/news.rss", { "if-none-match": tag });
    expect(updated.status).toBe(200);
    expect(await updated.text()).toContain("Second show");
    expect(getHeader(updated, "etag")).not.toBe(tag);
  });

  it("never shares contact form tokens or accepts a tag from a different page", async () => {
    await activateContactForm();
    await createTestSitePage("visiting");
    const page = await browse("/page/visiting");
    const tag = getHeader(page, "etag");
    const contact = await browse("/contact", { "if-none-match": tag });
    expect(contact.status).toBe(200);
    expect(await contact.text()).toContain('action="/contact"');
    expect(getHeader(contact, "cache-control")).toBe("private, no-store");
    expect(contact.headers.get("etag")).toBeNull();
  });

  it("does not validate a sitemap after the owner turns the site off", async () => {
    await enablePublicSite();
    const tag = getHeader(await browse("/sitemap.xml"), "etag");
    await disablePublicSite();
    const disabled = await browse("/sitemap.xml", { "if-none-match": tag });
    expect(disabled.status).toBe(404);
    expect(disabled.headers.get("etag")).toBeNull();
  });

  it("does not reuse a public page for a cookie or another resource", async () => {
    await enablePublicSite();
    const tag = getHeader(await browse("/"), "etag");
    const personal = await browse("/", {
      cookie: "visitor=1",
      "if-none-match": tag,
    });
    expect(personal.status).toBe(200);
    expect(getHeader(personal, "cache-control")).toBe("private, no-store");
    expect(personal.headers.get("etag")).toBeNull();
    const missing = await browse("/page/nonexistent", { "if-none-match": "*" });
    expect(missing.status).toBe(404);
    expect(missing.headers.get("etag")).toBeNull();
  });
});

describeWithEnv("time-sensitive public page revalidation", { db: true }, () => {
  enablePublicOrder();
  it("stops validating an order catalogue when registration closes without a write", async () => {
    const cutoff = Date.parse("2031-02-05T12:00:00Z");
    const listing = await createTestListing({
      closesAt: "2031-02-05T12:00",
      name: "Afternoon show",
    });
    using time = new FakeTime(cutoff - 5_000);
    const open = await browse("/order");
    expect(await open.text()).toContain(`name="select_${listing.id}"`);
    const tag = getHeader(open, "etag");
    expect(getHeader(open, "cache-control")).toContain("s-maxage=5,");
    expect((await browse("/order", { "if-none-match": tag })).status).toBe(304);
    time.tick(5_001);
    const closed = await browse("/order", { "if-none-match": tag });
    expect(closed.status).toBe(200);
    expect(await closed.text()).toContain("Unavailable");
    expect(getHeader(closed, "etag")).not.toBe(tag);
  });
});
