// test-groups: run-alone
// Another suite's fake clock can extend the primary read window past this test.
import { expect } from "@std/expect";
import { beforeEach, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { FakeTime } from "@std/testing/time";
import { topLevel } from "#test/blackbox/categories/support.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { createNewsPostForm } from "#test/blackbox/news/support.ts";
import { loggedIn, openSessionApi } from "#test/blackbox/settings.ts";
import { seedSitePage } from "#test/blackbox/shop-subjects.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  emptyResultSet,
  stubResultSet,
} from "#test-utils/db-helpers/result-set.ts";
import { aroundDbRead } from "#test-utils/db-helpers/row-check.ts";
import { withEnv } from "#test-utils/env.ts";
import { laggingReplica, rawDbClient } from "#test-utils/raw-db.ts";
import { enableFeature, enablePublicSite } from "#test-utils/settings.ts";

const categoryForPage = async (name: string) => {
  await enableFeature("categories");
  const app = await loggedIn();
  return { app, category: await topLevel(app, name) };
};

describeWithEnv("public page reads", { db: true }, () => {
  beforeEach(enablePublicSite);

  it("shows new menu links to the signed-in publisher before replication", async () => {
    const app = await loggedIn();
    const api = await openSessionApi(app);
    using clock = new FakeTime();
    using _lag = laggingReplica();
    const visit = async () => (await app.get("/")).html;
    const before = await visit();
    const link = 'href="/page/visit-us"';
    expect(before).not.toContain(link);
    expect(before).not.toContain('href="/news"');
    await seedSitePage(api, "Visit us", "visit-us");
    expect(await visit()).toContain(link);
    clock.tick(60_000);
    await createNewsPostForm(app, { name: "Opening night" });
    expect(await visit()).toContain('href="/news"');
  });

  it("uses the current category, terms, and setup flag after a peer write", async () => {
    const { app, category } = await categoryForPage("Summer shows");
    const path = `/category/${category.slug}`;
    await app.submit("/admin/settings/terms", {
      termsAndConditions: "Terms before the change",
    });
    // The owner's requests fill the ordinary process caches.
    expect((await app.get(path)).html).toContain("Summer shows");
    expect((await app.get("/terms")).html).toContain("Terms before the change");

    // Peer writes reach SQLite without this process's invalidation hooks.
    const peer = rawDbClient();
    await peer.batch([
      { args: [category.id], sql: "DELETE FROM categories WHERE id = ?" },
      "UPDATE settings SET value = 'The new terms apply' WHERE key = 'terms_and_conditions'",
    ]);
    const visitor = createApp(inProcess);
    expect((await visitor.get(path)).status).toBe(404);
    const terms = await visitor.get("/terms");
    expect(terms.status).toBe(200);
    expect(terms.html).toContain("The new terms apply");
    expect(terms.html).not.toContain("Terms before the change");

    await peer.execute("DELETE FROM settings WHERE key = 'setup_complete'");
    const inactive = await visitor.get("/terms");
    expect(inactive.status).toBe(503);
    expect(inactive.html).toContain("Not Activated");
    expect(inactive.html).toContain("This site has not been activated yet.");
    expect(inactive.headers.get("etag")).toBeNull();
    expect(inactive.headers.get("cache-control")).toBe("private, no-store");
  });

  it("serves a category present on the primary but absent from the replica", async () => {
    const { category } = await categoryForPage("Shows on the primary");
    using _remote = withEnv({ DB_URL: "libsql://primary.test" });
    using _replica = aroundDbRead(
      (sql) => /\bFROM\s+"?categories\b/i.test(sql),
      () => Promise.resolve(emptyResultSet()),
    );
    const page = await createApp(inProcess).get(`/category/${category.slug}`);
    expect(page.status).toBe(200);
    expect(page.html).toContain("Shows on the primary");
  });

  it("serves the right stylesheet for a new page while the replica lags", async () => {
    using clock = new FakeTime();
    using _remote = withEnv({ DB_URL: "libsql://primary.test" });
    const visitor = createApp(inProcess);
    const peer = rawDbClient();
    const css = (query: string) =>
      inProcess(new Request(`http://localhost/custom.css${query}`));
    await peer.batch([
      "INSERT OR REPLACE INTO settings (key, value) VALUES ('settings_version', '41')",
      "INSERT OR REPLACE INTO settings (key, value) VALUES ('custom_css', 'body{color:red}')",
    ]);
    expect(await (await css("?v=41")).text()).toBe("body{color:red}");
    clock.tick(60_000);
    await peer.batch([
      "UPDATE settings SET value = '42' WHERE key = 'settings_version'",
      "UPDATE settings SET value = 'body{color:blue}' WHERE key = 'custom_css'",
    ]);
    const replica = { css: "body{color:red}", value: "41", version: "41" };
    using _lag = aroundDbRead(
      (sql) =>
        sql.startsWith("SELECT value FROM settings WHERE key =") ||
        (sql.includes("AS version") && sql.includes("AS css")),
      () => Promise.resolve(stubResultSet([replica])),
    );
    expect((await visitor.get("/listings?probe=1")).html).toContain(
      "/custom.css?v=41",
    );
    expect((await visitor.get("/listings")).html).toContain("/custom.css?v=42");
    const current = await css("?v=42");
    expect(current.status).toBe(200);
    expect(await current.text()).toBe("body{color:blue}");
    expect(current.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
    for (const query of ["", "?v=41", "?v=43", "?v=42&v=42", "?v=42x"]) {
      const stale = await css(query);
      expect(stale.headers.get("cache-control")).toBe("no-store");
      expect(await stale.text()).toBe("body{color:blue}");
    }
  });

  it("keeps its loaded terms while another request changes the process snapshot", async () => {
    const owner = await loggedIn();
    const path = "/admin/settings/terms";
    await owner.submit(path, { termsAndConditions: "First terms img#8765" });
    const form = await owner.get(path);
    const visitor = createApp(inProcess);
    const paused = Promise.withResolvers<"image read">();
    const resume = Promise.withResolvers<void>();
    const db = rawDbClient();
    const batch = db.batch.bind(db);
    using _pause = stub(db, "batch", async (statements, mode) => {
      const rows = await batch(statements, mode);
      const readsImages = statements.some(
        (statement) =>
          typeof statement === "object" &&
          "sql" in statement &&
          /\bFROM\s+"?images\b/i.test(statement.sql) &&
          statement.sql.includes("filename"),
      );
      if (readsImages) {
        paused.resolve("image read");
        await resume.promise;
      }
      return rows;
    });
    const rendering = visitor.get("/terms");
    try {
      expect(await Promise.race([paused.promise, rendering])).toBe(
        "image read",
      );
      await owner.submitPage(form, path, {
        termsAndConditions: "Replacement terms",
      });
    } finally {
      resume.resolve();
    }
    const original = await rendering;
    expect(original.html).toContain("First terms");
    expect(original.headers.get("etag")).toBeNull();
    expect(original.headers.get("cache-control")).toBe("private, no-store");
    expect((await visitor.get("/terms")).html).toContain("Replacement terms");
  });
});
