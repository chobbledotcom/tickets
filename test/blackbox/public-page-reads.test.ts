import { expect } from "@std/expect";
import { beforeEach, it } from "@std/testing/bdd";
import { topLevel } from "#test/blackbox/categories-support.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { loggedIn } from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { emptyResultSet } from "#test-utils/db-helpers/result-set.ts";
import { aroundDbRead } from "#test-utils/db-helpers/row-check.ts";
import { withEnv } from "#test-utils/env.ts";
import { rawDbClient } from "#test-utils/raw-db.ts";
import { enableFeature, enablePublicSite } from "#test-utils/settings.ts";

const categoryForPage = async (name: string) => {
  await enableFeature("categories");
  const app = await loggedIn();
  return { app, category: await topLevel(app, name) };
};

describeWithEnv("public page reads", { db: true }, () => {
  beforeEach(enablePublicSite);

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
    expect((await visitor.get("/terms")).status).toBe(503);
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

  it("keeps its loaded terms while another request changes the process snapshot", async () => {
    const owner = await loggedIn();
    const path = "/admin/settings/terms";
    await owner.submit(path, { termsAndConditions: "First terms img#8765" });
    const form = await owner.get(path);
    const visitor = createApp(inProcess);
    const paused = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    using _pause = aroundDbRead(
      (sql) => /\bFROM\s+"?images\b/i.test(sql) && sql.includes("filename"),
      async (read) => {
        const rows = await read();
        paused.resolve();
        await resume.promise;
        return rows;
      },
    );
    const rendering = visitor.get("/terms");
    try {
      await Promise.race([
        paused.promise,
        rendering.then(() => {
          throw new Error("The terms page did not read its image.");
        }),
      ]);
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
