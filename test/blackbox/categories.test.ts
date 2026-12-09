/**
 * Admin category management, hierarchy rules, delete guards, and listing
 * category assignment.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  addTicket,
  assignListing,
  CATEGORIES,
  categoryEditForm,
  childOf,
  deleteCategory,
  makeCategory,
  NEW_CATEGORY,
  openShop,
  shopWithCategory,
  shopWithListing,
  shopWithTwoTickets,
  topLevel,
} from "#test/blackbox/categories-support.ts";
import {
  type App,
  createApp,
  type Fields,
  inProcess,
} from "#test/blackbox/driver.ts";
import { openApi } from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";

/** Create a category that the form refuses, and read the message it shows. */
const createRefused = async (
  app: App,
  fields: Fields,
  message: string,
): Promise<void> => {
  const made = await app.submit(NEW_CATEGORY, fields, CATEGORIES);
  expect((await app.get(made.location ?? "")).html).toContain(message);
};

describeWithEnv("admin categories", { db: true }, () => {
  it("appears after Listings and creates a category with a parent and order", async () => {
    const { app } = await openShop();
    const settings = await app.get("/admin/settings");
    const listingAt = settings.html.indexOf('href="/admin/listings"');
    const categoriesAt = settings.html.indexOf('href="/admin/categories"');

    expect(listingAt).toBeGreaterThan(-1);
    expect(categoriesAt).toBeGreaterThan(listingAt);

    const parent = await topLevel(app, "Shows", 1);
    const child = await childOf(app, parent.id, "Evening shows", 2);

    const list = await app.get(CATEGORIES);
    expect(list.html).toContain("Shows");
    expect(list.html).toContain("Evening shows");
    expect(list.html).toContain(`href="/admin/categories/${parent.id}"`);
    expect(list.html).toContain(`href="/admin/categories/${child.id}"`);
  });

  it("edits a category and prevents self and multi-level cycles", async () => {
    const { app } = await openShop();
    const root = await topLevel(app, "Old name", 0);
    const child = await childOf(app, root.id, "Child", 1);
    const grandchild = await childOf(app, child.id, "Grandchild", 1);

    const rootEditPage = await app.get(`${CATEGORIES}/${root.id}`);
    expect(rootEditPage.html).not.toContain(`value="${child.id}"`);
    expect(rootEditPage.html).not.toContain(`value="${grandchild.id}"`);

    const fields = {
      description: "New words.",
      name: "New name",
      parentCategoryId: "",
      slug: root.slug,
      sortOrder: "7",
    };
    const saved = await app.submit(`${CATEGORIES}/${root.id}/edit`, fields);
    expect(saved.status).toBe(302);

    const selfCycle = await app.submit(`${CATEGORIES}/${root.id}/edit`, {
      ...fields,
      parentCategoryId: String(root.id),
    });
    expect(selfCycle.status).toBe(400);
    expect(selfCycle.html).toContain("A category cannot sit under itself.");

    const deepCycle = await app.submit(`${CATEGORIES}/${root.id}/edit`, {
      ...fields,
      parentCategoryId: String(grandchild.id),
    });
    expect(deepCycle.status).toBe(400);
    expect(deepCycle.html).toContain("A category cannot sit under itself.");

    const page = await app.get(`${CATEGORIES}/${root.id}`);
    expect(page.html).toContain("New name");
    expect(page.html).toContain("New words.");
    expect(page.html).toMatch(/name="sortOrder"[^>]*value="7"/);
  });

  it("preserves submitted parent and order when an edit is refused", async () => {
    const { app } = await openShop();
    const first = await topLevel(app, "First", 1);
    const second = await topLevel(app, "Second", 2);

    const refused = await app.submit(`${CATEGORIES}/${first.id}/edit`, {
      description: "Draft description",
      name: "First edited",
      parentCategoryId: String(second.id),
      slug: second.slug,
      sortOrder: "42",
    });
    expect(refused.status).toBe(400);
    expect(refused.html).toContain(
      "That slug is already in use by a category.",
    );
    expect(refused.html).toMatch(/name="sortOrder"[^>]*value="42"/);
    expect(refused.html).toMatch(
      new RegExp(`<option[^>]*selected[^>]*value="${second.id}"`),
    );
  });

  it("links a category on the listing creation and duplication forms", async () => {
    const { app, category } = await shopWithCategory("Shows");
    const create = await app.get("/admin/listing/new?template=custom");
    expect(create.html).toContain('name="categoryIds"');
    expect(create.html).toContain("Shows");
    expect(create.html.indexOf('name="categoryIds"')).toBeLessThan(
      create.html.indexOf('name="description"'),
    );
    expect(create.html).not.toContain("categoryOrder");

    const made = await app.submit(
      "/admin/listing/new?template=custom",
      {
        categoryIds: String(category.id),
        maxAttendees: "10",
        name: "Cat Ticket",
        unitPrice: "0",
      },
      "/admin/listing",
    );
    expect(made.status).toBe(302);
    const listingsPage = await app.get("/admin/listings");
    const listingId = Number(
      listingsPage.html.match(/\/admin\/listing\/(\d+)/)?.[1] ?? Number.NaN,
    );

    const dupPage = await app.get(`/admin/listing/${listingId}/duplicate`);
    expect(dupPage.html).toMatch(
      new RegExp(
        `<input[^>]*name="categoryIds"[^>]*value="${category.id}"[^>]*checked|<input[^>]*checked[^>]*name="categoryIds"[^>]*value="${category.id}"`,
      ),
    );
    const duplicated = await app.submit(
      `/admin/listing/${listingId}/duplicate`,
      { name: "Cat Ticket Copy" },
      "/admin/listing",
    );
    expect(duplicated.status).toBe(302);

    const publicPage = await app.get(`/category/${category.slug}`);
    expect(publicPage.html).toContain("Cat Ticket");
    expect(publicPage.html).toContain("Cat Ticket Copy");
  });

  it("links listings from the category edit page and preserves order on listing edit", async () => {
    const { app, category, first, second } = await shopWithTwoTickets(
      "Blue Ticket",
      "Red Ticket",
    );
    const { action, page, pagePath } = await categoryEditForm(app, category.id);

    expect(page.html).toContain(`action="${action}"`);
    expect(page.html).not.toContain(
      `/admin/categories/${category.id}/set-listings`,
    );
    expect(page.html.match(/type="submit"/g) ?? []).toHaveLength(1);

    const firstLinked = await app.submit(
      pagePath,
      { listingIds: String(second.id) },
      action,
    );
    expect(firstLinked.status).toBe(302);

    const linked = await app.submit(
      pagePath,
      { listingIds: [String(second.id), String(first.id)] },
      action,
    );
    expect(linked.status).toBe(302);

    // Editing a linked listing keeps its per-category order intact.
    const edited = await app.submit(`/admin/listing/${first.id}/edit`, {
      categoryIds: String(category.id),
      description: "Updated text",
    });
    expect(edited.status).toBe(302);

    const publicPage = await app.get(`/category/${category.slug}`);
    expect(publicPage.html.indexOf("Red Ticket")).toBeLessThan(
      publicPage.html.indexOf("Blue Ticket"),
    );

    const kept = await app.submit(pagePath, {}, action);
    expect(kept.status).toBe(302);
    expect((await app.get(`/category/${category.slug}`)).html).toContain(
      "Blue Ticket",
    );

    const unlinked = await app.submit(pagePath, { listingIds: null }, action);
    expect(unlinked.status).toBe(302);
    expect((await app.get(`/category/${category.slug}`)).html).not.toContain(
      "Blue Ticket",
    );
  });

  it("clears category links and updates counts when a linked listing is deleted", async () => {
    const { app, category, listing } = await shopWithListing("Blue Ticket");
    expect((await assignListing(app, listing.id, category.id)).status).toBe(
      302,
    );
    expect((await app.get(CATEGORIES)).html).toMatch(
      /Shows<\/a><\/td><td>1<\/td>/,
    );

    const deleted = await app.submit(`/admin/listing/${listing.id}/delete`, {
      confirmIdentifier: "Blue Ticket",
    });
    expect(deleted.status).toBe(302);

    expect((await app.get(CATEGORIES)).html).toMatch(
      /Shows<\/a><\/td><td>0<\/td>/,
    );
    expect((await app.get(`/category/${category.slug}`)).html).not.toContain(
      "Blue Ticket",
    );
  });

  it("shows no listing links while the shop has no listings", async () => {
    const { app, category } = await shopWithCategory("Shows");
    const page = await app.get(`${CATEGORIES}/${category.id}`);
    expect(page.html).toContain("No listings yet.");
    expect(page.html).not.toContain(
      `/admin/categories/${category.id}/set-listings`,
    );
  });

  it("refuses a listing choice the category page cannot accept", async () => {
    const { app, category } = await shopWithTwoTickets(
      "Blue Ticket",
      "Red Ticket",
    );
    const { action, pagePath } = await categoryEditForm(app, category.id);

    /* jscpd:ignore-start -- static data, not code */
    const refused: readonly string[] = ["oops", "999999"];
    /* jscpd:ignore-end */
    expect(refused).toHaveLength(2);
    for (const listingIds of refused) {
      const refusedSave = await app.submit(pagePath, { listingIds }, action);
      expect(refusedSave.status).toBe(400);
      expect(refusedSave.html).toContain("A chosen listing is not available.");
    }
  });

  it("warns on GET and refuses POST when deleting a category that has children", async () => {
    const { app, category: parent } = await shopWithCategory("Shows");
    await childOf(app, parent.id, "Evening shows", 2);

    const deletePage = await app.get(`${CATEGORIES}/${parent.id}/delete`);
    expect(deletePage.status).toBe(200);
    expect(deletePage.html).toContain(
      "Move or delete the child categories first.",
    );

    const refused = await deleteCategory(app, parent.id, "Shows");
    expect(refused.status).toBe(302);
    const page = await app.get(
      refused.location ?? `${CATEGORIES}/${parent.id}/delete`,
    );
    expect(page.html).toContain("Move or delete the child categories first.");
  });

  it("deletes a category, keeps its listing, and removes the link", async () => {
    const { app, category, listing } = await shopWithListing("Blue Ticket");
    await assignListing(app, listing.id, category.id);

    const deleted = await deleteCategory(app, category.id, "Shows");
    expect(deleted.status).toBe(302);

    const list = await app.get(CATEGORIES);
    expect(list.html).not.toContain("Shows");
    const cleared = await app.submit(`/admin/listing/${listing.id}/edit`, {});
    expect(cleared.status).toBe(302);
    const edit = await app.get(`/admin/listing/${listing.id}/edit`);
    expect(edit.html).toContain("Blue Ticket");
    expect(edit.html).not.toContain('name="categoryIds"');
  });

  it("removes a category from a listing and appends when adding to a populated category", async () => {
    const { app, category, first, second } = await shopWithTwoTickets(
      "First Ticket",
      "Second Ticket",
    );
    const other = await topLevel(app, "Music", 2);

    await assignListing(app, first.id, category.id);
    await assignListing(app, second.id, [category.id, other.id]);

    const firstPage = await app.get(`/category/${category.slug}`);
    expect(firstPage.html.indexOf("First Ticket")).toBeLessThan(
      firstPage.html.indexOf("Second Ticket"),
    );

    // Unticking a category from a listing removes only that link.
    const removed = await app.submit(`/admin/listing/${second.id}/edit`, {
      categoryIds: String(other.id),
    });
    expect(removed.status).toBe(302);
    expect((await app.get(`/category/${category.slug}`)).html).not.toContain(
      "Second Ticket",
    );
    expect((await app.get(`/category/${other.slug}`)).html).toContain(
      "Second Ticket",
    );
  });

  it("refuses parent and order values the create form cannot accept", async () => {
    const { app } = await openShop();
    /* jscpd:ignore-start -- static data, not code */
    const refused: readonly [Fields, string][] = [
      [
        { name: "Bad parent", parentCategoryId: "abc", sortOrder: "0" },
        "The parent category does not exist.",
      ],
      [
        { name: "Missing parent", parentCategoryId: "999999", sortOrder: "0" },
        "The parent category does not exist.",
      ],
      [
        { name: "Bad order", parentCategoryId: "", sortOrder: "-1" },
        "Order must be 0 or greater",
      ],
      [
        { name: "Word order", parentCategoryId: "", sortOrder: "abc" },
        "Order must be a whole number",
      ],
    ];
    /* jscpd:ignore-end */
    expect(refused).toHaveLength(4);
    for (const [fields, message] of refused) {
      await createRefused(app, fields, message);
    }
  });

  it("refuses category values the listing form cannot accept", async () => {
    const { app, listing } = await shopWithListing("Blue Ticket");
    const edit = `/admin/listing/${listing.id}/edit`;

    expect((await app.submit(edit, { categoryIds: "abc" })).status).toBe(400);
    expect((await app.submit(edit, { categoryIds: "999999" })).status).toBe(
      400,
    );
    expect(
      (await makeCategory(app, { name: "Extra", sortOrder: "0" })).id,
    ).toBeGreaterThan(0);
  });

  it("hides admin category nav and blocks listing category writes while the feature is off", async () => {
    const offApp = createApp(inProcess);
    await offApp.logIn();
    const api = await openApi(offApp);
    const offListing = await addTicket(api, "Off Ticket");
    expect((await offApp.get("/admin/settings")).html).not.toContain(
      'href="/admin/categories"',
    );
    expect(
      (
        await offApp.submit(`/admin/listing/${offListing.id}/edit`, {
          categoryIds: "1",
        })
      ).status,
    ).toBe(400);
  });
});
