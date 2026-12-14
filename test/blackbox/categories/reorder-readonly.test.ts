/**
 * Black-box tests for cross-isolate category reads, read-only mode viewing,
 * drag-and-drop category reordering, active public category highlighting, and
 * customisable category page headings.
 */

import { createClient } from "@libsql/client";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { requireValue } from "#shared/required-value.ts";
import {
  CATEGORIES,
  makeCategory,
  NEW_CATEGORY,
  setListingsMode,
  shopWithListing,
} from "#test/blackbox/categories/support.ts";
import { openShop } from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";

/** Simulate another edge isolate inserting a category directly into the shared
 *  database without clearing this isolate's in-memory row cache. */
const insertCategoryFromPeerIsolate = async (
  sourceId: number,
): Promise<number> => {
  const client = createClient({
    url: requireValue(Deno.env.get("DB_URL"), "DB_URL missing"),
  });
  try {
    const result = await client.execute({
      args: [sourceId],
      sql: `INSERT INTO categories (slug, slug_index, name, description, parent_category_id, sort_order)
            SELECT slug, 'peer-isolate-slug-index', name, description, NULL, 99
              FROM categories WHERE id = ?
            RETURNING id`,
    });
    return Number(result.rows[0]?.id);
  } finally {
    client.close();
  }
};

describeWithEnv(
  "categories cache, read-only, reorder, and public UX",
  { db: true },
  () => {
    it("loads a newly created category on admin pages even when the row cache is warm", async () => {
      const { app } = await openShop();
      const first = await makeCategory(app, { name: "Shows" });

      // Warm this isolate's categories cache before a peer isolate inserts a row.
      expect((await app.get(`/category/${first.slug}`)).status).toBe(200);
      expect((await app.get(CATEGORIES)).status).toBe(200);

      const peerId = await insertCategoryFromPeerIsolate(first.id);

      const detail = await app.get(`${CATEGORIES}/${peerId}`);
      expect(detail.status).toBe(200);
      expect(detail.html).toContain("Shows");

      const list = await app.get(CATEGORIES);
      expect(list.status).toBe(200);
      expect(list.html).toContain(`href="/admin/categories/${peerId}"`);
    });

    it("shows the category address without a link when the public site is off", async () => {
      const { app } = await openShop();
      const category = await makeCategory(app, { name: "Shows" });
      const path = `/category/${category.slug}`;
      await app.submit("/admin/features/site", { enabled: null });
      const overview = await app.get(`${CATEGORIES}/${category.id}`);
      expect(overview.status).toBe(200);
      expect(overview.html).toContain(path);
      expect(overview.html).not.toContain(`href="${path}"`);
    });

    it("lets operators view the categories list and category overview in read-only mode without editing", async () => {
      const { app, category, listing } =
        await shopWithListing("Read-Only Ticket");
      const child = await makeCategory(app, {
        name: "Evening",
        parentCategoryId: String(category.id),
      });
      await app.submit(`/admin/listing/${listing.id}/edit`, {
        categoryIds: String(category.id),
      });

      const detailPath = `${CATEGORIES}/${category.id}`;
      const writable = await app.get(detailPath);
      const writeTabs = ["edit", "actions"].map(
        (tab) => `href="${detailPath}/${tab}"`,
      );
      for (const link of writeTabs) expect(writable.html).toContain(link);

      const actions = await app.get(`${detailPath}/actions`);
      expect(actions.status).toBe(200);
      expect(actions.html).toContain(`${detailPath}/delete`);

      using _env = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });

      const overview = await app.get(`${CATEGORIES}/${category.id}`);
      expect(overview.status).toBe(200);
      expect(overview.html).toContain("Shows");
      expect(overview.html).toContain(`/category/${category.slug}`);
      expect(overview.html).toContain("Read-Only Ticket");
      expect(overview.html).toContain("Evening");
      for (const link of writeTabs) expect(overview.html).not.toContain(link);

      const childOverview = await app.get(`${CATEGORIES}/${child.id}`);
      expect(childOverview.status).toBe(200);
      expect(childOverview.html).toContain(
        `href="/admin/categories/${category.id}"`,
      );
    });

    it("omits the Order field and reorders subcategories within their own table", async () => {
      const { app } = await openShop();
      const newPage = await app.get(NEW_CATEGORY);
      expect(newPage.html).not.toContain('name="sortOrder"');

      const first = await makeCategory(app, { name: "Alpha" });

      const editPage = await app.get(`${CATEGORIES}/${first.id}/edit`);
      expect(editPage.status).toBe(200);
      expect(editPage.html).not.toContain('name="sortOrder"');

      const initialList = await app.get(CATEGORIES);
      expect(initialList.html).not.toContain("<th>Order</th>");

      // Add subcategories under Alpha and reorder them within their own table.
      const subA = await makeCategory(app, {
        name: "Sub One",
        parentCategoryId: String(first.id),
      });
      const subB = await makeCategory(app, {
        name: "Sub Two",
        parentCategoryId: String(first.id),
      });

      const movedSub = await app.submit(
        CATEGORIES,
        { anchor: String(subA.id) },
        `${CATEGORIES}/${subB.id}/move-before`,
      );
      expect(movedSub.status).toBe(302);

      const withSubs = await app.get(CATEGORIES);
      expect(withSubs.html.indexOf("Sub Two")).toBeLessThan(
        withSubs.html.indexOf("Sub One"),
      );
    });

    it("highlights only the active category in public nav and renders only the category intro without h1 headings", async () => {
      const { app } = await openShop();
      await app.submit("/admin/site", { websiteTitle: "Festival Site" });
      await setListingsMode(app, "submenu");

      const parent = await makeCategory(app, {
        description: "## Welcome to Live Music\n\nPick a show below.",
        name: "Live Music",
      });
      const child = await makeCategory(app, {
        description: "Late sets every Friday.",
        name: "Club Nights",
        parentCategoryId: String(parent.id),
      });

      // Submenu mode on child category: only Club Nights is active (not Live Music or Listings).
      const childPage = await app.get(`/category/${child.slug}`);
      expect(childPage.status).toBe(200);
      expect(childPage.html).toContain(
        `<a class="active nav-indent-1" href="/category/${child.slug}">`,
      );
      expect(childPage.html).not.toContain(
        `<a class="active" href="/category/${parent.slug}">`,
      );
      expect(childPage.html).not.toContain(
        '<a class="active" href="/listings">',
      );
      // Both desktop subnav and mobile bar mark the active category.
      expect(
        (
          childPage.html.match(
            new RegExp(
              `<a class="active nav-indent-1" href="/category/${child.slug}">`,
              "g",
            ),
          ) ?? []
        ).length,
      ).toBe(2);

      // No site-name h1 and no category-name h1 on category pages.
      expect(childPage.html).not.toContain("<h1>Festival Site</h1>");
      expect(childPage.html).not.toContain("<h1>Club Nights</h1>");
      expect(childPage.html).toContain("Late sets every Friday.");

      const parentPage = await app.get(`/category/${parent.slug}`);
      expect(parentPage.status).toBe(200);
      expect(parentPage.html).not.toContain("<h1>Festival Site</h1>");
      expect(parentPage.html).not.toContain("<h1>Live Music</h1>");
      expect(parentPage.html).toContain("<h2>Welcome to Live Music</h2>");

      // Top-level categories mode highlights only the current top-level category.
      await setListingsMode(app, "categories");
      const topModeParent = await app.get(`/category/${parent.slug}`);
      expect(topModeParent.html).toContain(
        `<a class="active" href="/category/${parent.slug}">`,
      );
      const topModeChild = await app.get(`/category/${child.slug}`);
      expect(topModeChild.html).not.toContain(
        `<a class="active" href="/category/${parent.slug}">`,
      );
    });
  },
);
