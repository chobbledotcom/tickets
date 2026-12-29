// test-groups: run-alone - the organic wake throttle belongs to the isolate.
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { resetI18nForTest } from "#i18n";
import { inProcess } from "#test/blackbox/driver.ts";
import { loggedIn } from "#test/blackbox/settings.ts";
import { enablePublicOrder } from "#test/features/public/order/helpers.ts";
import { getHeader } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createGroupWithListings } from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import {
  createTestNewsPost,
  createTestSitePage,
} from "#test-utils/db-helpers/misc.ts";
import { aroundDbRead } from "#test-utils/db-helpers/row-check.ts";
import { withEnv } from "#test-utils/env.ts";
import { expectNotModified } from "#test-utils/public/page-reads.ts";
import { rawDbClient } from "#test-utils/raw-db.ts";
import { recordQueries } from "#test-utils/record-queries.ts";
import {
  activateContactForm,
  disablePublicSite,
  enablePublicSite,
  seedCountry,
} from "#test-utils/settings.ts";

const browse = (path: string, headers: HeadersInit = {}): Promise<Response> =>
  inProcess(new Request(`https://shop.example${path}`, { headers }));

const afterOpeningRead = (edit: () => Promise<unknown>) =>
  aroundDbRead(
    (query) => query.includes("pragma_schema_version"),
    async (read) => {
      const result = await read();
      await edit();
      return result;
    },
  );

const expectPolicy = (response: Response, seconds: number) => {
  expect(getHeader(response, "vary")).toBe(
    "Accept-Language, Cookie, Authorization, Proxy-Authorization",
  );
  expect(getHeader(response, "cache-control")).toBe(
    `public, max-age=0, s-maxage=${seconds}, must-revalidate`,
  );
};

const tracePage = async (path: string, headers?: HeadersInit) => {
  const queries: string[] = [];
  const restore = recordQueries(queries);
  try {
    return { queries, response: await browse(path, headers) };
  } finally {
    restore();
  }
};

const revalidate = async (path: string, tag: string) => {
  const { queries, response } = await tracePage(path, { "if-none-match": tag });
  await expectNotModified(response, tag);
  expectPolicy(response, 60);
  return queries;
};

describeWithEnv("public page revalidation", { db: true }, () => {
  it("revalidates the sitemap from one database read without rebuilding it", async () => {
    await enablePublicSite();
    const first = await browse("/sitemap.xml");
    expect(await first.text()).toContain("<urlset");
    expectPolicy(first, 60);
    const tag = getHeader(first, "etag");
    expect(await revalidate("/sitemap.xml", tag)).toHaveLength(1);
    const existing = await browse("/sitemap.xml", { "if-none-match": "*" });
    expect(existing.status).toBe(304);
    expect(getHeader(existing, "etag")).toBe(tag);
  });

  it("keeps an open sitemap tag for non-UK sites with regular groups and holidays", async () => {
    await enablePublicSite();
    await seedCountry("US");
    const { group } = await createGroupWithListings("Summer shows", [
      "Opening act",
    ]);
    await rawDbClient().execute(
      "INSERT INTO holidays (name, start_date, end_date) VALUES ('Break', '2026-01-01', '2099-12-31')",
    );
    const response = await browse("/sitemap.xml");
    expect(response.status).toBe(200);
    expect(await response.text()).toContain(`/ticket/${group.slug}`);
    expect(getHeader(response, "etag")).toMatch(/^W\/"p1\.open\./);
  });

  it("ends idle renders at the revision check even with a live lease", async () => {
    await enablePublicSite();
    await createTestNewsPost("Opening night");
    using time = new FakeTime();
    await browse("/listings");
    const db = rawDbClient();
    await db.execute(
      "UPDATE maintenance_tasks SET next_run_at = 9999999999999",
    );
    await db.execute(
      "UPDATE maintenance_tasks SET next_run_at = 0, lease_token = 'held', lease_expires_at = 9999999999999 WHERE name = 'database_pruning'",
    );
    for (const path of ["/", "/listings", "/feeds/news.rss"]) {
      time.tick(61_000);
      const { queries, response } = await tracePage(path);
      expect(response.status).toBe(200);
      expectPolicy(response, 60);
      expect(queries.at(-1)).toContain("pragma_schema_version");
      expect(queries.at(-1)).toContain("maintenance_tasks");
    }
    time.tick(61_000);
    const wildcard = await tracePage("/listings", { "if-none-match": "*" });
    expect(wildcard.response.status).toBe(304);
    expect(wildcard.queries.at(-1)).toContain("pragma_schema_version");
  });

  it("checks for missing work after the idle throttle expires", async () => {
    await enablePublicSite();
    using time = new FakeTime();
    const path = "/listings";
    await browse(path);
    const db = rawDbClient();
    await db.execute(
      "UPDATE maintenance_tasks SET next_run_at = 9999999999999",
    );
    time.tick(61_000);
    await browse(path);
    await db.execute(
      "DELETE FROM maintenance_tasks WHERE name = 'database_pruning'",
    );
    const pruning = async () => {
      const result = await db.execute(
        "SELECT last_finished_at FROM maintenance_tasks WHERE name = 'database_pruning'",
      );
      return result.rows;
    };
    await browse(path);
    expect(await pruning()).toEqual([]);
    {
      // The throttle expires after the first revision read, during the render.
      using _advance = aroundDbRead(
        (query) => query.startsWith("SELECT key, value FROM settings WHERE"),
        (read) => {
          time.tick(61_000);
          return read();
        },
      );
      expect((await browse(path)).status).toBe(200);
    }
    expect(Number((await pruning())[0]?.last_finished_at)).toBeGreaterThan(0);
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
    await rawDbClient().execute(
      "UPDATE maintenance_tasks SET next_run_at = 9999999999999",
    );
    const tag = getHeader(await browse(path), "etag");
    time.tick(61_000);
    const idle = await revalidate(path, tag);
    expect(idle).toHaveLength(1);
    expect(idle[0]).toContain("maintenance_tasks");
    const throttled = await revalidate(path, tag);
    expect(throttled).toHaveLength(1);
    expect(throttled[0]).not.toContain("maintenance_tasks");
    time.tick(61_000);
    expect((await revalidate(path, tag))[0]).toContain("maintenance_tasks");
  });

  it("checks the route before the site has the current maintenance schema", async () => {
    await enablePublicSite();
    const db = rawDbClient();
    for (const change of [
      "ALTER TABLE maintenance_tasks DROP COLUMN completed_at",
      "DROP TABLE maintenance_tasks",
    ]) {
      await db.execute(change);
      const { queries, response } = await tracePage("/page/missing", {
        "if-none-match": "*",
      });
      expect(response.status).toBe(404);
      expect(response.headers.get("etag")).toBeNull();
      expect(queries.some((query) => query.includes("maintenance_tasks"))).toBe(
        true,
      );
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
    try {
      using _env = withEnv({ I18N_REPLACEMENTS: "home|start" });
      resetI18nForTest();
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

  it("never shares contact form tokens but caches text-only contact pages", async () => {
    await activateContactForm();
    await createTestSitePage("visiting");
    await browse("/page/visiting");
    const page = await browse("/page/visiting");
    const tag = getHeader(page, "etag");
    await revalidate("/page/visiting", tag);
    const contact = await browse("/contact", { "if-none-match": tag });
    expect(contact.status).toBe(200);
    expect(await contact.text()).toContain('action="/contact"');
    expect(getHeader(contact, "cache-control")).toBe("private, no-store");
    expect(contact.headers.get("etag")).toBeNull();

    const owner = await loggedIn();
    const editor = await owner.get("/admin/site/contact");
    await owner.submitPage(editor, "/admin/site/contact/form", {
      contactFormEnabled: null,
    });
    await owner.submit("/admin/site/contact", {
      contactPageText: "Call the box office.",
    });
    const textOnly = await browse("/contact");
    expect(textOnly.status).toBe(200);
    expect(await textOnly.text()).toContain("Call the box office.");
    expectPolicy(textOnly, 60);
    await revalidate("/contact", getHeader(textOnly, "etag"));
  });

  it("does not validate a sitemap after the owner turns the site off", async () => {
    await enablePublicSite();
    const tag = getHeader(await browse("/sitemap.xml"), "etag");
    await disablePublicSite();
    const disabled = await browse("/sitemap.xml", { "if-none-match": tag });
    expect(disabled.status).toBe(404);
    expect(disabled.headers.get("etag")).toBeNull();
  });

  it("refuses warm home and page tags if a page leaves the menu during the render", async () => {
    await enablePublicSite();
    await browse("/listings");
    const db = rawDbClient();
    const hideDuringVisit = async (slug: string, path: string) => {
      const page = await createTestSitePage(slug);
      const before = await browse(path);
      using _edit = afterOpeningRead(() =>
        db.execute({
          args: [page.id],
          sql: "UPDATE site_pages SET hidden = 1 WHERE id = ? AND hidden = 0",
        }),
      );
      const raced = await browse(path);
      expect(raced.headers.get("etag")).toBeNull();
      expect(getHeader(raced, "cache-control")).toBe("private, no-store");
      return { after: await browse(path), before, raced };
    };
    const home = await hideDuringVisit("directions", "/");
    const link = 'href="/page/directions"';
    expect(await home.before.text()).toContain(link);
    expect(await home.raced.text()).toContain(link);
    expect(await home.after.text()).not.toContain(link);
    const page = await hideDuringVisit("programme", "/page/programme");
    expect(getHeader(page.before, "x-robots-tag")).toBe("index, follow");
    expect(getHeader(page.raced, "x-robots-tag")).toBe("index, follow");
    expect(getHeader(page.after, "x-robots-tag")).toBe("noindex, nofollow");
  });

  it("keeps a home page private when a migration ends during the render", async () => {
    await enablePublicSite();
    const db = rawDbClient();
    await db.execute({
      args: [new Date().toISOString()],
      sql: "INSERT INTO settings (key, value) VALUES ('migration_lock', ?)",
    });
    using _finish = afterOpeningRead(() =>
      db.execute({ sql: "DELETE FROM settings WHERE key = 'migration_lock'" }),
    );
    const response = await browse("/");
    expect(response.status).toBe(200);
    expect(response.headers.get("etag")).toBeNull();
    expect(getHeader(response, "cache-control")).toBe("private, no-store");
  });

  it("does not reuse a public page for a cookie or another resource", async () => {
    await enablePublicSite();
    await browse("/");
    const tag = getHeader(await browse("/"), "etag");
    const reads = await revalidate("/", tag);
    expect(reads).toHaveLength(1);
    expect(reads[0]).not.toContain("SELECT key, value FROM settings");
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
    expectPolicy(open, 5);
    time.tick(2_000);
    const hit = await browse("/order", { "if-none-match": tag });
    expect(hit.status).toBe(304);
    expectPolicy(hit, 3);
    time.tick(3_001);
    const closed = await browse("/order", { "if-none-match": tag });
    expect(closed.status).toBe(200);
    expect(await closed.text()).toContain("Unavailable");
    expect(getHeader(closed, "etag")).not.toBe(tag);
  });
});

describeWithEnv("public responses delayed by maintenance", { db: true }, () => {
  for (const status of [200, 304]) {
    it(`does not extend freshness past a cutoff on a ${status}`, async () => {
      await enablePublicSite();
      await createTestListing();
      const cutoff = `${status === 200 ? 2037 : 2038}-01-05T18:00:00Z`;
      using _env = withEnv({ READ_ONLY_FROM: cutoff });
      using time = new FakeTime(Date.parse(cutoff) - 66_000);
      const path = "/listings";
      await browse(path);
      await rawDbClient().execute(
        "UPDATE maintenance_tasks SET next_run_at = 0 WHERE name = 'database_pruning'",
      );
      const tag = getHeader(await browse(path), "etag");
      time.tick(61_000);
      using _delay = aroundDbRead(
        (statement) =>
          /INSERT OR IGNORE INTO "?maintenance_tasks/i.test(statement),
        (read) => {
          time.tick(6_000);
          return read();
        },
      );
      const response = await browse(
        path,
        status === 304 ? { "if-none-match": tag } : {},
      );
      expect(response.status).toBe(status);
      expect(Date.now()).toBeGreaterThan(Date.parse(cutoff));
      expectPolicy(response, 0);
    });
  }
});
