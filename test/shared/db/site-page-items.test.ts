/**
 * Technical database invariants for `site_page_items`: in-transaction integrity
 * guards, direct (no-tx) removal, page-scoped composite-key arrange with stale
 * ids, atomic cascade delete keeping library images, and request-cache
 * invalidation.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { executeBatch } from "#db/client.ts";
import { appendImageToItem, getImagesForItem } from "#db/images.ts";
import { records } from "#db/record-table.ts";
import {
  addPageItem,
  allPageItemsPart,
  clearItemEdgesStatement,
  deleteSitePageWithEdges,
  getItemsForPage,
  invalidatePageItemsCache,
  removePageItem,
  sitePageItemOrder,
} from "#features/site-pages/items-db.ts";
import { sitePageItemTargets } from "#features/site-pages/target.ts";
import { makeImage } from "#test-utils/admin-images.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestSitePage } from "#test-utils/db-helpers/misc.ts";
import { readTestPart } from "#test-utils/record-queries.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

const getAllPageItems = () => readTestPart(allPageItemsPart());

describeWithEnv("db > site-page-items", { db: true }, () => {
  it("enforces missing-page, duplicate, single-parent, self-loop, and ancestor-cycle guards in transaction", async () => {
    const a = await createTestSitePage("anc-a");
    const b = await createTestSitePage("anc-b");
    const c = await createTestSitePage("anc-c");

    expect(await addPageItem(9999, "listing", 1)).toBe(false);
    expect(await addPageItem(a.id, "page", 9999)).toBe(false);
    expect(await addPageItem(a.id, "page", a.id)).toBe(false);
    expect(await addPageItem(a.id, "listing", 7)).toBe(true);
    expect(await addPageItem(a.id, "listing", 7)).toBe(false);

    expect(await addPageItem(a.id, "page", b.id)).toBe(true);
    expect(await addPageItem(c.id, "page", b.id)).toBe(false);
    expect(await addPageItem(b.id, "page", a.id)).toBe(false);
    expect(await getAllPageItems()).toEqual([
      { itemId: 7, itemType: "listing", pageId: a.id, sortOrder: 0 },
      { itemId: b.id, itemType: "page", pageId: a.id, sortOrder: 1 },
    ]);
  });

  it("removes directly by composite key and arranges per page while skipping gone items", async () => {
    const p = await createTestSitePage("swap");
    const q = await createTestSitePage("swap-other");
    await addPageItem(p.id, "listing", 5);
    await addPageItem(p.id, "group", 5);
    await addPageItem(q.id, "listing", 5);
    expect(await getItemsForPage(p.id)).toEqual([
      { itemId: 5, itemType: "listing", pageId: p.id, sortOrder: 0 },
      { itemId: 5, itemType: "group", pageId: p.id, sortOrder: 1 },
    ]);

    await sitePageItemOrder.arrange({
      keys: [
        ["group", 999],
        ["group", 5],
        ["listing", 5],
      ],
      scope: p.id,
    });
    expect(await getItemsForPage(p.id)).toEqual([
      { itemId: 5, itemType: "group", pageId: p.id, sortOrder: 1 },
      { itemId: 5, itemType: "listing", pageId: p.id, sortOrder: 2 },
    ]);
    expect((await getItemsForPage(q.id))[0]?.sortOrder).toBe(0);

    await withRequestContext(async () => {
      expect((await getAllPageItems()).length).toBe(3);
      await removePageItem(p.id, "listing", 5);
      expect((await getAllPageItems()).length).toBe(2);
    });
    expect((await getItemsForPage(p.id)).map((i) => i.itemType)).toEqual([
      "group",
    ]);
  });

  it("cascades row, incoming/outgoing edges, and image uses while keeping library images and clearing cache", async () => {
    const parent = await createTestSitePage("parent");
    const child = await createTestSitePage("kid");
    const image = await makeImage("Page hero");
    await addPageItem(parent.id, "page", child.id);
    await addPageItem(child.id, "listing", 42);
    await appendImageToItem(image.id, { id: child.id, kind: "page" });

    await withRequestContext(async () => {
      expect((await getAllPageItems()).length).toBe(2);
      await deleteSitePageWithEdges(child.id);
      expect(await getAllPageItems()).toEqual([]);
    });
    expect(await records.site_pages.find(child.id)).toBeNull();
    expect(await getImagesForItem("page", child.id)).toEqual([]);
    expect(await records.images.find(image.id)).not.toBeNull();

    const other = await createTestSitePage("h2");
    await addPageItem(parent.id, "listing", 50);
    await addPageItem(other.id, "listing", 50);
    await executeBatch([
      clearItemEdgesStatement(sitePageItemTargets.of("listing")(50)),
    ]);
    invalidatePageItemsCache();
    expect(await getAllPageItems()).toEqual([]);
  });
});
