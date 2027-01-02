/**
 * Technical database invariants for `site_pages` that are not observable over
 * HTTP: ciphertext at rest, content-free nav projection, blind-index sync,
 * strictly increasing sort order, request-context cache invalidation, and stale
 * reorder resilience.
 */

import { assert, assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { hmacHash } from "#crypto/hashing.ts";
import { queryAll } from "#db/client.ts";
import { isGroupSlugTaken } from "#db/groups.ts";
import { isSlugTaken } from "#db/listings/records.ts";
import { type NewRecord, records } from "#db/record-table.ts";
import { sql } from "#db/sql.ts";
import {
  getSitePageBySlugIndex,
  sitePageOrder,
  sitePages,
  updateSitePage,
} from "#features/site-pages/db.ts";
import { getAllCacheStats } from "#shared/cache/registry.ts";
import { expectEncryptedAtRest } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestSitePage } from "#test-utils/db-helpers/misc.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import type { SitePage } from "#types";

const makePage = async (
  slug: string,
  extra: Partial<NewRecord<"site_pages">> = {},
): Promise<SitePage> =>
  records.site_pages.insert({
    name: `Name ${slug}`,
    slug,
    slugIndex: await hmacHash(slug),
    sortOrder: 0,
    ...extra,
  });

describeWithEnv("db > site-pages", { db: true }, () => {
  it("stores free text encrypted at rest, omits content from nav rows, and registers its cache", async () => {
    const created = await makePage("about", {
      content: "Hello **world**",
      metaTitle: "About us",
      sortOrder: 5,
    });
    await makePage("alpha", { sortOrder: 1 });
    const raw = await queryAll<{
      content: string;
      name: string;
      slug: string;
    }>(
      sql`SELECT slug, name, content FROM site_pages WHERE id = ${created.id}`,
    );
    expectEncryptedAtRest(raw[0]?.name, raw[0]?.slug, raw[0]?.content);
    assert(!raw[0]?.name.includes("Name about"));

    sitePages.invalidate();
    const nav = await sitePages.getAll();
    expect(nav.map((r) => r.slug)).toEqual(["alpha", "about"]);
    expect(nav[0]).not.toHaveProperty("content");
    expect(await records.site_pages.find(9999)).toBeNull();
    assertArrayIncludes(
      getAllCacheStats().map((stat) => stat.name),
      ["site_pages"],
    );
  });

  it("assigns strictly increasing sortOrder, invalidates nav cache mid-request, and blocks cross-table slugs", async () => {
    await withRequestContext(async () => {
      await sitePages.getAll();
      const first = await createTestSitePage("o-a", {
        content: "Body",
        metaTitle: "Meta",
        name: "First",
      });
      const second = await createTestSitePage("o-b");
      const third = await createTestSitePage("o-c");
      expect(first.sortOrder).toBeLessThan(second.sortOrder);
      expect(second.sortOrder).toBeLessThan(third.sortOrder);
      assertArrayIncludes(
        (await sitePages.getAll()).map((r) => r.slug),
        ["o-a", "o-b", "o-c"],
      );
      expect(await records.site_pages.find(first.id)).toEqual(first);
      expect(await isSlugTaken("o-a")).toBe(true);
      expect(await isGroupSlugTaken("o-a")).toBe(true);
    });
  });

  it("syncs blind index on rename, reports missing updates, and ignores deleted ids on arrange", async () => {
    const created = await createTestSitePage("before-move");
    const updated = await updateSitePage(created.id, {
      content: "new",
      hidden: false,
      metaDescription: "new",
      metaTitle: "new",
      name: "New",
      slug: "after-move",
    });
    expect(updated.ok).toBe(true);
    if (updated.ok) {
      expect(updated.value).toMatchObject({
        content: "new",
        metaDescription: "new",
        metaTitle: "new",
        name: "New",
        slug: "after-move",
      });
    }
    expect(
      (await getSitePageBySlugIndex(await hmacHash("after-move")))?.id,
    ).toBe(created.id);
    expect(
      await getSitePageBySlugIndex(await hmacHash("before-move")),
    ).toBeNull();
    expect(
      await updateSitePage(99_999, {
        content: "",
        hidden: false,
        metaDescription: "",
        metaTitle: "",
        name: "Ghost",
        slug: "ghost-page",
      }),
    ).toEqual({ error: "notFound", ok: false });

    await sitePageOrder.arrange({ keys: [9999, created.id] });
    sitePages.invalidate();
    expect(
      (await sitePages.getAll()).find((r) => r.id === created.id)?.sortOrder,
    ).toBe(1);
  });
});
