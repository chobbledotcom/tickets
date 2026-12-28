import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { hmacHash } from "#crypto/hashing.ts";
import { readPage, readPart } from "#db/fill-together.ts";
import { records } from "#db/record-table.ts";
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
});
