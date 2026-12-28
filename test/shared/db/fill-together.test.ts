import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { hmacHash } from "#crypto/hashing.ts";
import {
  cachedPart,
  combinePageParts,
  primaryPart,
  projectPart,
  readPage,
  readPageWithStatement,
  readPart,
  readWhenPresent,
  whenPart,
  withAlongside,
} from "#db/fill-together.ts";
import { records } from "#db/record-table.ts";
import { sql } from "#db/sql.ts";
import { hasNewsPostsPart } from "#features/news/db.ts";
import { sitePages, sitePagesNavPart } from "#features/site-pages/db.ts";
import {
  allPageItemsPart,
  getAllPageItems,
} from "#features/site-pages/items-db.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import { countDatabaseCalls } from "#test-utils/subrequest-budget.ts";

const navParts = () => ({
  items: allPageItemsPart(),
  news: hasNewsPostsPart(),
  pages: sitePagesNavPart(),
});

describeWithEnv("db > fill-together", { db: true }, () => {
  it("answers the nav's three reads in a single round trip", async () => {
    await withRequestContext(async () => {
      const calls = await countDatabaseCalls(1, () => readPage(navParts()));

      expect(calls).toBe(1);
    });
  });

  it("leaves every read's own cache holding the answer", async () => {
    await withRequestContext(async () => {
      await readPage(navParts());

      // Nothing reads again: the batch's answers are what these serve.
      const calls = await countDatabaseCalls(0, async () => {
        expect(await readPage(navParts())).toEqual({
          items: [],
          news: false,
          pages: [],
        });
        expect(await readPart(hasNewsPostsPart())).toBe(false);
        expect(await sitePages.getAll()).toEqual([]);
        expect(await getAllPageItems()).toEqual([]);
      });

      expect(calls).toBe(0);
    });
  });

  it("serves the rows a later reader expects, with sealed columns opened", async () => {
    const page = await records.site_pages.insert({
      hidden: true,
      name: "About us",
      slug: "about-us",
      slugIndex: await hmacHash("about-us"),
      sortOrder: 3,
    });

    await withRequestContext(async () => {
      await readPage(navParts());

      expect(await sitePages.getAll()).toEqual([
        {
          hidden: true,
          id: page.id,
          name: "About us",
          slug: "about-us",
          sortOrder: 3,
        },
      ]);
      expect(await readPart(hasNewsPostsPart())).toBe(false);
    });
  });

  it("asks nothing when there are no reads to fill", async () => {
    const calls = await countDatabaseCalls(0, () => readPage({}));

    expect(calls).toBe(0);
  });

  it("whenPart skips building the part when the condition is false", async () => {
    const calls: string[] = [];
    const skipped = whenPart(
      false,
      () => {
        // single-assignment-ignore: records test call order
        calls.push("built");
        return cachedPart([], () => "value");
      },
      "fallback",
    );
    const active = whenPart(
      true,
      () => {
        // single-assignment-ignore: records test call order
        calls.push("built");
        return cachedPart([], () => "value");
      },
      "fallback",
    );

    expect(await readPage({ active, skipped })).toEqual({
      active: "value",
      skipped: "fallback",
    });
    expect(calls).toEqual(["built"]);
  });

  it("readWhenPresent reads primary and secondary parts in one batch", async () => {
    const page = await records.site_pages.insert({
      hidden: false,
      name: "Batch page",
      slug: "batch-page",
      slugIndex: await hmacHash("batch-page"),
      sortOrder: 1,
    });
    await withRequestContext(async () => {
      const calls = await countDatabaseCalls(1, async () => {
        const result = await readWhenPresent(
          records.site_pages.onePart(page.id),
          { all: records.site_pages.allPart() },
        );
        expect(result?.primary.id).toBe(page.id);
        expect(result?.all.map((row) => row.id)).toContain(page.id);
      });
      expect(calls).toBe(1);
    });
  });

  it("readWhenPresent skips secondary rows on missing or rejected primary", async () => {
    const readSecondary = () => {
      throw new Error("secondary rows must not run");
    };
    const missing = await readWhenPresent(
      cachedPart([], () => null),
      {
        secondary: cachedPart([], readSecondary),
      },
    );
    expect(missing).toBeNull();

    const rejected = await readWhenPresent(
      cachedPart([], () => ({ ok: false })),
      { secondary: cachedPart([], readSecondary) },
      (value) => value.ok,
    );
    expect(rejected).toBeNull();
  });

  it("readWhenPresent waits for alongside promises and propagates primary policy", async () => {
    const events: string[] = [];
    const primary = projectPart(
      records.site_pages.onePrimaryPart(999999),
      (v) => v,
    );
    const secondary = cachedPart(
      [],
      () => "done",
      (async () => {
        await Promise.resolve();
        // single-assignment-ignore: records test call order
        events.push("alongside");
      })(),
    );
    const result = await readWhenPresent(primary, { secondary });
    expect(result).toBeNull();
    expect(events).toEqual(["alongside"]);
  });

  it("deduplicates identical SQL statements inside one readPage and fans results to all listeners", async () => {
    const page = await records.site_pages.insert({
      hidden: false,
      name: "Dedup page",
      slug: "dedup-page",
      slugIndex: await hmacHash("dedup-page"),
      sortOrder: 1,
    });
    const calls = await countDatabaseCalls(1, async () => {
      const result = await readPage({
        first: records.site_pages.onePart(page.id),
        second: records.site_pages.onePart(page.id),
      });
      expect(result.first?.id).toBe(page.id);
      expect(result.second?.id).toBe(page.id);
    });
    expect(calls).toBe(1);
    const saved = await readPageWithStatement(
      {
        first: records.site_pages.onePart(page.id),
        second: records.site_pages.onePart(page.id),
      },
      sql`SELECT 1`,
    );
    expect(saved.first?.id).toBe(page.id);
    expect(saved.second?.id).toBe(page.id);
  });

  it("primaryPart marks reads primary and withAlongside merges inner alongside promises", async () => {
    const events: string[] = [];
    const inner = cachedPart(
      [],
      () => "ok",
      Promise.resolve().then(() => {
        // single-assignment-ignore: records test call order
        events.push("inner");
      }),
    );
    const wrapped = withAlongside(
      inner,
      Promise.resolve().then(() => {
        // single-assignment-ignore: records test call order
        events.push("outer");
      }),
    );
    const combined = combinePageParts({ wrapped });
    expect(await readPart(combined)).toEqual({ wrapped: "ok" });
    expect(events).toEqual(["inner", "outer"]);
    const forced = primaryPart(records.site_pages.onePart(999999));
    expect(forced.reads[0]?.needsPrimary?.()).toBe(true);
  });
});
