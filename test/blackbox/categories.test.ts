/**
 * Categories: the admin record, the listing assignment, the public category
 * page, and the settings choice that controls the public Listings link.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  type App,
  createApp,
  type Fields,
  inProcess,
  type Page,
} from "#test/blackbox/driver.ts";
import {
  addListing,
  loggedInWithFeatures,
  openApi,
} from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const CATEGORIES = "/admin/categories";
const NEW_CATEGORY = `${CATEGORIES}/new`;

/** The slug a category edit page shows. */
const slugOf = (html: string): string => {
  const input = (html.match(/<input\b[^>]*>/gi) ?? []).find((tag) =>
    tag.includes('name="slug"'),
  );
  const slug = input?.match(/\svalue="([^"]*)"/)?.[1];
  if (slug === undefined) {
    throw new Error("The category edit page shows no slug box.");
  }
  return slug;
};

/** Create one category through its form. */
const makeCategory = async (
  app: App,
  fields: Fields,
): Promise<{ id: number; page: Page; slug: string }> => {
  const made = await app.submit(NEW_CATEGORY, fields, CATEGORIES);
  if (made.status !== 302 || made.location === null) {
    throw new Error(`Creating the category answered ${made.status}.`);
  }
  const id = Number(
    made.location.match(/\/admin\/categories\/(\d+)/)?.[1] ?? Number.NaN,
  );
  const page = await app.get(`${CATEGORIES}/${id}`);
  return { id, page, slug: slugOf(page.html) };
};

/** The category edit form on one category page. */
const categoryEditForm = async (
  app: App,
  categoryId: number,
): Promise<{ action: string; page: Page; pagePath: string }> => {
  const pagePath = `${CATEGORIES}/${categoryId}`;
  return {
    action: `${pagePath}/edit`,
    page: await app.get(pagePath),
    pagePath,
  };
};

const topLevel = (app: App, name: string, sortOrder: number) =>
  makeCategory(app, {
    name,
    parentCategoryId: "",
    sortOrder: String(sortOrder),
  });

const childOf = (app: App, parentId: number, name: string, sortOrder: number) =>
  makeCategory(app, {
    name,
    parentCategoryId: String(parentId),
    sortOrder: String(sortOrder),
  });

const assignListing = (
  app: App,
  listingId: number,
  categoryId: number,
): Promise<Page> =>
  app.submit(`/admin/listing/${listingId}/edit`, {
    categoryIds: String(categoryId),
  });

const deleteCategory = (app: App, id: number, name: string): Promise<Page> =>
  app.submit(`${CATEGORIES}/${id}/delete`, { confirmIdentifier: name });

/** Save the public Listings link choice. */
const setListingsMode = (app: App, mode: string): Promise<Page> =>
  app.submit(
    "/admin/settings",
    { publicListingsMode: mode },
    "/admin/settings/public-listings-mode",
  );

const listingsLink = '<a href="/listings">Listings</a>';

const openShop = async () => {
  const app = await loggedInWithFeatures();
  return { api: await openApi(app), app };
};

/** A shop with one top level category. */
const shopWithCategory = async (name: string) => {
  const { api, app } = await openShop();
  return { api, app, category: await topLevel(app, name, 1) };
};

const addTicket = (api: Awaited<ReturnType<typeof openApi>>, name: string) =>
  addListing(api, { max_attendees: 10, name });

/** A shop with one category and two tickets in it. */
const shopWithTwoTickets = async (firstName: string, secondName: string) => {
  const { api, app, category } = await shopWithCategory("Shows");
  const first = await addTicket(api, firstName);
  const second = await addTicket(api, secondName);
  return { app, category, first, second };
};

/** A shop with one category and one ticket. */
const shopWithListing = async (name: string) => {
  const { api, app, category } = await shopWithCategory("Shows");
  return { api, app, category, listing: await addTicket(api, name) };
};

/** A shop with the public Listings link set to one mode. */
const shopInMode = async (mode: string) => {
  const { app } = await openShop();
  const saved = await setListingsMode(app, mode);
  expect(saved.status).toBe(302);
  return app;
};

/** Create a category that the form refuses, and read the message it shows. */
const createRefused = async (
  app: App,
  fields: Fields,
  message: string,
): Promise<void> => {
  const made = await app.submit(NEW_CATEGORY, fields, CATEGORIES);
  expect((await app.get(made.location ?? "")).html).toContain(message);
};

describeWithEnv("categories", { db: true }, () => {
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

  it("edits a category name and order", async () => {
    const { app } = await openShop();
    const category = await topLevel(app, "Old name", 0);

    const fields = {
      description: "New words.",
      name: "New name",
      parentCategoryId: "",
      slug: category.slug,
      sortOrder: "7",
    };
    const saved = await app.submit(`${CATEGORIES}/${category.id}/edit`, fields);
    expect(saved.status).toBe(302);

    const cycle = await app.submit(`${CATEGORIES}/${category.id}/edit`, {
      ...fields,
      parentCategoryId: String(category.id),
    });
    expect(cycle.status).toBe(400);
    expect(cycle.html).toContain("A category cannot sit under itself.");

    const page = await app.get(`${CATEGORIES}/${category.id}`);
    expect(page.html).toContain("New name");
    expect(page.html).toContain("New words.");
    expect(page.html).toMatch(/name="sortOrder"[^>]*value="7"/);
  });

  it("links a category on the listing creation form", async () => {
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

    const publicPage = await app.get(`/category/${category.slug}`);
    expect(publicPage.html).toContain("Cat Ticket");
  });

  it("assigns a listing to a category and shows it on the category page", async () => {
    const { api, app, category, listing } =
      await shopWithListing("Blue Ticket");
    const hidden = await addListing(api, {
      hidden: true,
      max_attendees: 10,
      name: "Hidden Ticket",
    });

    const saved = await assignListing(app, listing.id, category.id);
    expect(saved.status).toBe(302);
    await assignListing(app, hidden.id, category.id);

    const editPage = await app.get(`/admin/listing/${listing.id}/edit`);
    expect(editPage.html).toMatch(
      new RegExp(`name="categoryIds"[^>]*value="${category.id}"`),
    );
    expect(editPage.html.indexOf('name="categoryIds"')).toBeLessThan(
      editPage.html.indexOf('name="description"'),
    );
    expect(editPage.html).not.toContain("categoryOrder");

    const publicPage = await app.get(`/category/${category.slug}`);
    expect(publicPage.status).toBe(200);
    expect(publicPage.html).toContain("Blue Ticket");
    expect(publicPage.html).not.toContain("Hidden Ticket");
    expect(publicPage.html).toContain("Shows");

    const adminList = await app.get(CATEGORIES);
    expect(adminList.html).toMatch(/Shows<\/a><\/td><td>2<\/td>/);

    await setListingsMode(app, "submenu");
    const listingsPage = await app.get("/listings");
    expect(listingsPage.html).toContain(
      'class="admin-subnav listing-category-subnav"',
    );
    expect(listingsPage.html).toContain(`href="/category/${category.slug}"`);
    expect(listingsPage.html).toContain("Shows");
    expect(
      listingsPage.html.indexOf(`href="/category/${category.slug}"`),
    ).toBeGreaterThan(listingsPage.html.indexOf('href="/listings"'));
    expect(listingsPage.html).not.toContain("category-index");
  });

  it("links listings from the category edit page", async () => {
    const { app, category, first } = await shopWithTwoTickets(
      "Blue Ticket",
      "Red Ticket",
    );
    const { action, page, pagePath } = await categoryEditForm(app, category.id);

    expect(page.html).toContain(`action="${action}"`);
    expect(page.html).not.toContain(
      `/admin/categories/${category.id}/set-listings`,
    );
    expect(page.html.match(/type="submit"/g) ?? []).toHaveLength(1);
    expect(page.html).toContain("Blue Ticket");
    expect(page.html).toContain("Red Ticket");

    const linked = await app.submit(
      pagePath,
      { listingIds: String(first.id) },
      action,
    );
    expect(linked.status).toBe(302);
    const publicPage = await app.get(`/category/${category.slug}`);
    expect(publicPage.html).toContain("Blue Ticket");
    expect(publicPage.html).not.toContain("Red Ticket");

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

  it("shows a child category link on its parent page", async () => {
    const { app, category: parent } = await shopWithCategory("Shows");
    const child = await childOf(app, parent.id, "Evening shows", 2);

    const page = await app.get(`/category/${parent.slug}`);
    expect(page.status).toBe(200);
    expect(page.html).toContain(`href="/category/${child.slug}"`);
    expect(page.html).toContain("Evening shows");
  });

  it("refuses to delete a category that has children", async () => {
    const { app, category: parent } = await shopWithCategory("Shows");
    await childOf(app, parent.id, "Evening shows", 2);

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

  it("shows only the Listings link in the default mode", async () => {
    const app = await shopInMode("default");
    const category = await topLevel(app, "Shows", 1);

    const [home, listings] = await Promise.all([
      app.get("/"),
      app.get("/listings"),
    ]);
    expect(home.html).toContain(listingsLink);
    expect(home.html).not.toContain(`/category/${category.slug}`);
    expect(listings.status).toBe(200);
  });

  it("replaces the Listings link with top level categories and returns 404 for /listings", async () => {
    const app = await shopInMode("categories");
    const second = await topLevel(app, "Second", 2);
    const first = await topLevel(app, "First", 1);

    const [home, listings, sitemap] = await Promise.all([
      app.get("/"),
      app.get("/listings"),
      app.get("/sitemap.xml"),
    ]);
    expect(listings.status).toBe(404);
    expect(home.html).not.toContain(listingsLink);
    expect(home.html.indexOf(`href="/category/${first.slug}"`)).toBeLessThan(
      home.html.indexOf(`href="/category/${second.slug}"`),
    );
    expect(sitemap.status).toBe(200);
    expect(sitemap.html).not.toContain("/listings");
    expect(sitemap.html).toContain(`/category/${first.slug}`);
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
        "Order must be zero or more.",
      ],
    ];
    /* jscpd:ignore-end */
    expect(refused).toHaveLength(3);
    for (const [fields, message] of refused) {
      await createRefused(app, fields, message);
    }
  });

  it("refuses a slug another category already uses", async () => {
    const { app } = await openShop();
    const first = await topLevel(app, "First", 1);
    const second = await topLevel(app, "Second", 2);

    const refused = await app.submit(`${CATEGORIES}/${first.id}/edit`, {
      description: "",
      name: "First",
      parentCategoryId: "",
      slug: second.slug,
      sortOrder: "1",
    });
    expect(refused.status).toBe(400);
    expect(refused.html).toContain(
      "That slug is already in use by a category.",
    );
  });

  it("serves a missing category with 404 and a category with no listings", async () => {
    const app = await loggedInWithFeatures();
    expect((await app.get("/category/not-there")).status).toBe(404);

    const category = await makeCategory(app, {
      description: "Live shows.",
      name: "Shows",
      parentCategoryId: "",
      sortOrder: "1",
    });
    const page = await app.get(`/category/${category.slug}`);
    expect(page.status).toBe(200);
    expect(page.html).toContain("Live shows.");
  });

  it("answers 404 for a category page while the feature is off", async () => {
    const app = await loggedInWithFeatures();
    await app.submit("/admin/features/categories", { enabled: "false" });

    expect((await app.get("/category/not-there")).status).toBe(404);
  });

  it("refuses category values the listing form cannot accept", async () => {
    const { app, listing } = await shopWithListing("Blue Ticket");
    const edit = `/admin/listing/${listing.id}/edit`;

    expect((await app.submit(edit, { categoryIds: "abc" })).status).toBe(400);
    expect((await app.submit(edit, { categoryIds: "999999" })).status).toBe(
      400,
    );
  });

  it("refuses a category the listing form did not show while the feature is off", async () => {
    const app = createApp(inProcess);
    await app.logIn();
    const api = await openApi(app);
    const listing = await addTicket(api, "Blue Ticket");
    const refused = await app.submit(`/admin/listing/${listing.id}/edit`, {
      categoryIds: "1",
    });
    expect(refused.status).toBe(400);
  });
});
