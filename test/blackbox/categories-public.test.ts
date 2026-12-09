/**
 * Public category pages, visitor category navigation modes, sitemap entries,
 * daily date filtering, and the settings menu choice diagrams.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  assignListing,
  childOf,
  LISTINGS_LINK,
  makeCategory,
  openShop,
  setListingsMode,
  shopInMode,
  shopWithCategory,
  shopWithListing,
  topLevel,
} from "#test/blackbox/categories-support.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import {
  addListing,
  loggedInWithFeatures,
  openApi,
} from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("public categories and navigation", { db: true }, () => {
  it("shows active public listings without the generic All listings heading", async () => {
    const { api, app, category, listing } =
      await shopWithListing("Blue Ticket");
    const hidden = await addListing(api, {
      hidden: true,
      max_attendees: 10,
      name: "Hidden Ticket",
    });
    const inactive = await addListing(api, {
      active: false,
      max_attendees: 10,
      name: "Inactive Ticket",
    });

    await assignListing(app, listing.id, category.id);
    await assignListing(app, hidden.id, category.id);
    await assignListing(app, inactive.id, category.id);

    const publicPage = await app.get(`/category/${category.slug}`);
    expect(publicPage.status).toBe(200);
    expect(publicPage.html).toContain("Blue Ticket");
    expect(publicPage.html).not.toContain("Hidden Ticket");
    expect(publicPage.html).not.toContain("Inactive Ticket");
    expect(publicPage.html).not.toContain("<h2>All listings</h2>");
    expect(publicPage.html).not.toContain("<h1>Shows</h1>");
  });

  it("renders a category in gallery mode and shows child category links in dragged order", async () => {
    const {
      app,
      category: parent,
      listing,
    } = await shopWithListing("Gallery Ticket");
    await assignListing(app, listing.id, parent.id);
    const late = await childOf(app, parent.id, "Late shows");
    const evening = await childOf(app, parent.id, "Evening");
    const afternoon = await childOf(app, parent.id, "Afternoon");

    // Drag Afternoon before Late shows and Evening before Late shows.
    await app.submit(
      "/admin/categories",
      { anchor: String(late.id) },
      `/admin/categories/${afternoon.id}/move-before`,
    );
    await app.submit(
      "/admin/categories",
      { anchor: String(late.id) },
      `/admin/categories/${evening.id}/move-before`,
    );

    await app.submit("/admin/site/listings", { listingMode: "image" });

    const page = await app.get(`/category/${parent.slug}`);
    expect(page.status).toBe(200);
    expect(page.html).toContain("card-grid");
    expect(page.html).toContain("Gallery Ticket");
    const aAt = page.html.indexOf(`href="/category/${afternoon.slug}"`);
    const bAt = page.html.indexOf(`href="/category/${evening.slug}"`);
    const lateAt = page.html.indexOf(`href="/category/${late.slug}"`);
    expect(aAt).toBeGreaterThan(-1);
    expect(aAt).toBeLessThan(bAt);
    expect(bAt).toBeLessThan(lateAt);
  });

  it("filters daily listings on a category page by ?date=", async () => {
    const { api, app, category } = await shopWithCategory("Workshops");
    const daily = await addListing(api, {
      bookable_days: ["Monday"],
      listing_type: "daily",
      max_attendees: 10,
      maximum_days_after: 365,
      minimum_days_before: 0,
      name: "Monday Workshop",
    });
    await assignListing(app, daily.id, category.id);

    const unfiltered = await app.get(`/category/${category.slug}`);
    expect(unfiltered.status).toBe(200);
    expect(unfiltered.html).toContain(`action="/category/${category.slug}"`);
    expect(unfiltered.html).toContain("Monday Workshop");

    // 2027-01-05 is a Tuesday, so the Monday-only workshop is unavailable.
    const filtered = await app.get(
      `/category/${category.slug}?date=2027-01-05`,
    );
    expect(filtered.status).toBe(200);
    expect(filtered.html).toContain(`href="/category/${category.slug}"`);
    expect(filtered.html).toContain("Unavailable");
  });

  it("shows only the Listings link in the default mode", async () => {
    const app = await shopInMode("default");
    const category = await topLevel(app, "Shows");

    const [home, listings] = await Promise.all([
      app.get("/"),
      app.get("/listings"),
    ]);
    expect(home.html).toContain(LISTINGS_LINK);
    expect(home.html).not.toContain(`/category/${category.slug}`);
    expect(listings.status).toBe(200);
  });

  it("hides child categories outside their parent page in submenu mode", async () => {
    const app = await shopInMode("submenu");
    const parent = await topLevel(app, "Shows");
    const child = await childOf(app, parent.id, "Evening shows");
    const grandchild = await childOf(app, child.id, "Late shows");

    const listingsPage = await app.get("/listings");
    expect(listingsPage.status).toBe(200);
    expect(listingsPage.html).toContain(
      '<a href="/listings">Listings</a><ul class="admin-subnav listing-category-subnav">',
    );
    expect(listingsPage.html).toContain('aria-label="Categories"');
    expect(listingsPage.html).toContain(`href="/category/${parent.slug}"`);
    expect(listingsPage.html).not.toContain(`href="/category/${child.slug}"`);
    expect(listingsPage.html).not.toContain(
      `href="/category/${grandchild.slug}"`,
    );
    expect(
      (
        listingsPage.html.match(
          new RegExp(`href="/category/${parent.slug}"`, "g"),
        ) ?? []
      ).length,
    ).toBe(2);

    const parentPage = await app.get(`/category/${parent.slug}`);
    expect(parentPage.html).toContain(`href="/category/${parent.slug}"`);
    expect(parentPage.html).toContain(`href="/category/${child.slug}"`);
    expect(parentPage.html).not.toContain(
      `href="/category/${grandchild.slug}"`,
    );
    expect(parentPage.html).toContain("Evening shows");
    expect(parentPage.html).toContain(
      `class="nav-indent-1" href="/category/${child.slug}"`,
    );
    expect(
      parentPage.html.indexOf(`href="/category/${parent.slug}"`),
    ).toBeLessThan(parentPage.html.indexOf(`href="/category/${child.slug}"`));

    const childPage = await app.get(`/category/${child.slug}`);
    expect(childPage.html).toContain(`href="/category/${parent.slug}"`);
    expect(childPage.html).toContain(`href="/category/${child.slug}"`);
    expect(childPage.html).toContain(`href="/category/${grandchild.slug}"`);
    expect(childPage.html).toContain("Late shows");
    expect(childPage.html).toContain(
      `class="nav-indent-2" href="/category/${grandchild.slug}"`,
    );
    expect(childPage.html).toContain(
      `<a class="active nav-indent-1" href="/category/${child.slug}">`,
    );
  });

  it("replaces the Listings link with top level categories and returns 404 for /listings", async () => {
    const app = await shopInMode("categories");
    const first = await topLevel(app, "First");
    const second = await topLevel(app, "Second");
    const nested = await childOf(app, first.id, "Nested");

    const [home, listings, sitemap] = await Promise.all([
      app.get("/"),
      app.get("/listings"),
      app.get("/sitemap.xml"),
    ]);
    expect(listings.status).toBe(404);
    expect(home.html).not.toContain(LISTINGS_LINK);
    expect(home.html).not.toContain(`/category/${nested.slug}`);
    expect(home.html.indexOf(`href="/category/${first.slug}"`)).toBeLessThan(
      home.html.indexOf(`href="/category/${second.slug}"`),
    );
    expect(sitemap.status).toBe(200);
    expect(sitemap.html).not.toContain("/listings");
    expect(sitemap.html).toContain(`/category/${first.slug}`);
    expect(sitemap.html).toContain(`/category/${nested.slug}`);
  });

  it("serves a missing category with 404 and renders description on an empty category", async () => {
    const app = await loggedInWithFeatures();
    expect((await app.get("/category/not-there")).status).toBe(404);

    const category = await makeCategory(app, {
      description: "Live shows.",
      name: "Shows",
      parentCategoryId: "",
    });
    const page = await app.get(`/category/${category.slug}`);
    expect(page.status).toBe(200);
    expect(page.html).toContain("Live shows.");
  });

  it("blocks disabling Categories while categories exist", async () => {
    const { app } = await openShop();
    const category = await topLevel(app, "Shows");
    expect((await app.get(`/category/${category.slug}`)).status).toBe(200);

    const featurePage = await app.get("/admin/features/categories");
    expect(featurePage.status).toBe(200);
    expect(featurePage.html).not.toContain('value="false"');
    await setListingsMode(app, "categories");
    expect((await app.get(`/category/${category.slug}`)).status).toBe(200);
  });

  it("answers 404 for category pages and hides category menu settings while the feature is off", async () => {
    const offApp = createApp(inProcess);
    await offApp.logIn();
    await offApp.submit("/admin/features/site", { enabled: "true" });
    expect((await offApp.get("/category/not-there")).status).toBe(404);
    expect((await offApp.get("/")).html).toContain(LISTINGS_LINK);
    expect((await offApp.get("/sitemap.xml")).html).toContain("/listings");
    const offSiteListings = await offApp.get("/admin/site/listings");
    expect(offSiteListings.status).toBe(200);
    expect(offSiteListings.html).not.toContain('name="publicListingsMode"');
  });

  it("shows all four illustrated category menu choices on Site > Listings when Categories is on", async () => {
    const onApp = await loggedInWithFeatures();
    const onSiteListings = await onApp.get("/admin/site/listings");
    expect(onSiteListings.status).toBe(200);
    expect(onSiteListings.html).toContain("Category menu links");
    expect(onSiteListings.html).toContain('name="publicListingsMode"');
    expect(onSiteListings.html).toContain(
      'class="radios category-menu-options"',
    );
    expect(onSiteListings.html).toContain("Listings link only");
    expect(onSiteListings.html).toContain("Listings link with sub-menu");
    expect(onSiteListings.html).toContain("Top level categories");
    expect(onSiteListings.html).toContain("Hidden");
    expect(
      (onSiteListings.html.match(/class="menu-preview"/g) ?? []).length,
    ).toBe(4);

    const api = await openApi(onApp);
    expect(
      (await addListing(api, { max_attendees: 5, name: "Smoke" })).id,
    ).toBeGreaterThan(0);
  });
});
