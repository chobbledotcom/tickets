// test-groups: run-alone - the organic wake throttle belongs to the isolate.
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { resetI18nForTest } from "#i18n";
import { inProcess } from "#test/blackbox/driver.ts";
import { enablePublicOrder } from "#test/features/public/order/helpers.ts";
import { getHeader } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import {
  createTestNewsPost,
  createTestSitePage,
} from "#test-utils/db-helpers/misc.ts";
import { withEnv } from "#test-utils/env.ts";
import { rawDbClient } from "#test-utils/raw-db.ts";
import { recordQueries } from "#test-utils/record-queries.ts";
import {
  activateContactForm,
  disablePublicSite,
  enablePublicSite,
} from "#test-utils/settings.ts";

const browse = (path: string, headers: HeadersInit = {}): Promise<Response> =>
  inProcess(new Request(`https://shop.example${path}`, { headers }));

const revalidate = async (path: string, tag: string) => {
  const queries: string[] = [];
  const restore = recordQueries(queries);
  try {
    const response = await browse(path, { "if-none-match": tag });
    expect(response.status).toBe(304);
    expect(await response.text()).toBe("");
    expect(getHeader(response, "etag")).toBe(tag);
    return queries;
  } finally {
    restore();
  }
};

describeWithEnv("public page revalidation", { db: true }, () => {
  it("revalidates the sitemap from one database read without rebuilding it", async () => {
    await enablePublicSite();
    const first = await browse("/sitemap.xml");
    expect(await first.text()).toContain("<urlset");
    const tag = getHeader(first, "etag");
    expect(await revalidate("/sitemap.xml", tag)).toHaveLength(1);
    const existing = await browse("/sitemap.xml", { "if-none-match": "*" });
    expect(existing.status).toBe(304);
    expect(getHeader(existing, "etag")).toBe(tag);
  });

  it("wakes due work on a 304 and checks idle listings in one read", async () => {
    await enablePublicSite();
    using time = new FakeTime("2032-01-01T00:00:00Z");
    const path = "/listings";
    await browse(path);
    await rawDbClient().execute(
      "UPDATE maintenance_tasks SET next_run_at = 0 WHERE name = 'database_pruning'",
    );
    const dueTag = getHeader(await browse(path), "etag");
    time.tick(61_000);
    await revalidate(path, dueTag);
    const result = await rawDbClient().execute(
      "SELECT next_run_at FROM maintenance_tasks WHERE name = 'database_pruning'",
    );
    expect(Number(result.rows[0]?.next_run_at)).toBeGreaterThan(0);
    const tag = getHeader(await browse(path), "etag");
    time.tick(61_000);
    expect(await revalidate(path, tag)).toHaveLength(1);
  });

  it("checks the route before the site has the current maintenance schema", async () => {
    await enablePublicSite();
    using _clock = new FakeTime("2033-01-01T00:00:00Z");
    const db = rawDbClient();
    for (const change of [
      "ALTER TABLE maintenance_tasks DROP COLUMN completed_at",
      "DROP TABLE maintenance_tasks",
    ]) {
      await db.execute(change);
      const page = await browse("/page/missing", { "if-none-match": "*" });
      expect(page.status).toBe(404);
      expect(page.headers.get("etag")).toBeNull();
    }
  });

  it("renders new site wording instead of validating the old copy", async () => {
    await enablePublicSite();
    const path = "/listings";
    await browse(path);
    const first = await browse(path);
    expect(await first.text()).toContain(">Home</a>");
    const tag = getHeader(first, "etag");
    await revalidate(path, tag);
    using _env = withEnv({ I18N_REPLACEMENTS: "home|start" });
    resetI18nForTest();
    try {
      const updated = await browse(path, { "if-none-match": tag });
      expect(updated.status).toBe(200);
      expect(await updated.text()).toContain(">Start</a>");
      expect(getHeader(updated, "etag")).not.toBe(tag);
    } finally {
      resetI18nForTest();
    }
  });

  it("refreshes public content after a news write without a settings change", async () => {
    await enablePublicSite();
    await browse("/listings");
    await createTestNewsPost("Opening night");
    const first = await browse("/feeds/news.rss");
    expect(await first.text()).toContain("Opening night");
    const tag = getHeader(first, "etag");
    await revalidate("/feeds/news.rss", tag);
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
