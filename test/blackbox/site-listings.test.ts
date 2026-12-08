/**
 * Black-box tests for Site > Listings (/admin/site/listings) and its unified
 * Admin JSON API (/api/admin/site-pages/listings): single Save for Listings
 * intro, Listing mode, and Category menu links (including Hidden), plus the
 * conditional Public URL link to /listings.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import {
  addTicket,
  openShop,
  topLevel,
} from "#test/blackbox/categories-support.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import {
  followed,
  inputsNamed,
  isTicked,
  redirectOf,
} from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";

const SITE_LISTINGS = "/admin/site/listings";
const API_LISTINGS_PAGE = "/api/admin/site-pages/listings";
const PUBLIC_URL_LINK = 'href="/listings"';

const redirectPath = (sent: Parameters<typeof redirectOf>[0]): string =>
  new URL(redirectOf(sent), "http://localhost").pathname;

const chosenRadio = (html: string, field: string): string => {
  const chosen = inputsNamed(html, field).find(isTicked);
  const value = chosen?.match(/\svalue="([^"]*)"/)?.[1];
  if (value === undefined) {
    throw new Error(`No chosen radio for "${field}"`);
  }
  return value;
};

describeWithEnv("Site > Listings", { db: true }, () => {
  it("saves Listings intro, Listing mode, and Category menu links together with one Save button", async () => {
    const { api, app } = await openShop();

    const initial = await app.get(SITE_LISTINGS);
    expect(initial.status).toBe(200);
    expect(initial.html).toContain(PUBLIC_URL_LINK);
    expect(chosenRadio(initial.html, "listingMode")).toBe("text");
    expect(chosenRadio(initial.html, "publicListingsMode")).toBe("default");
    // Only one form and one Save button on the page.
    expect(
      (initial.html.match(/<button[^>]*type="submit"/g) ?? []).length,
    ).toBe(1);

    // Empty intro on an empty shop shows the empty-state note.
    const emptyDefault = await app.get("/listings");
    expect(emptyDefault.status).toBe(200);
    expect(emptyDefault.html).toContain("No listings listed.");

    // Save all three fields in one submission.
    const saved = await app.submit(SITE_LISTINGS, {
      listingMode: "image",
      listingsIntroText: "## Our Workshops\n\nPick a **session** below.",
      publicListingsMode: "submenu",
    });
    expect(redirectPath(saved)).toBe(SITE_LISTINGS);
    expect((await followed(app, saved)).html).toContain(
      "Listings page updated",
    );

    const after = await app.get(SITE_LISTINGS);
    expect(after.html).toContain("Our Workshops");
    expect(chosenRadio(after.html, "listingMode")).toBe("image");
    expect(chosenRadio(after.html, "publicListingsMode")).toBe("submenu");

    // Custom intro renders on /listings even before any listing is on sale.
    const emptyWithIntro = await app.get("/listings");
    expect(emptyWithIntro.html).toContain("<h2>Our Workshops</h2>");
    expect(emptyWithIntro.html).toContain("<strong>session</strong>");
    expect(emptyWithIntro.html).toContain("No listings listed.");

    // With a live listing, custom intro replaces the default All listings heading
    // and image mode renders gallery cards.
    await addTicket(api, "Summer Class");
    const liveWithIntro = await app.get("/listings");
    expect(liveWithIntro.html).toContain("<h2>Our Workshops</h2>");
    expect(liveWithIntro.html).toContain("Summer Class");
    expect(liveWithIntro.html).toContain("card-grid");
    expect(liveWithIntro.html).not.toContain("<h2>All listings</h2>");

    // Over-length intro and invalid radio values are refused, keeping stored values.
    const tooLong = await app.submit(SITE_LISTINGS, {
      listingsIntroText: "x".repeat(MAX_TEXTAREA_LENGTH + 1),
    });
    expect((await followed(app, tooLong)).html).toContain(
      `${MAX_TEXTAREA_LENGTH} characters or fewer`,
    );
    const badMode = await app.submit(SITE_LISTINGS, {
      listingMode: "nonsense",
    });
    expect((await followed(app, badMode)).html).toContain(
      "Invalid listing mode selection",
    );
    const badMenu = await app.submit(SITE_LISTINGS, {
      publicListingsMode: "nonsense",
    });
    expect((await followed(app, badMenu)).html).toContain(
      "Choose what the Listings link does.",
    );

    // Clearing Listings intro and switching back to text restores default rendering.
    const reset = await app.submit(SITE_LISTINGS, {
      listingMode: "text",
      listingsIntroText: "",
      publicListingsMode: "default",
    });
    expect(redirectPath(reset)).toBe(SITE_LISTINGS);
    const liveDefault = await app.get("/listings");
    expect(liveDefault.html).toContain("<h2>All listings</h2>");
    expect(liveDefault.html).not.toContain("Our Workshops");
    expect(liveDefault.html).not.toContain("card-grid");
  });

  it("hides the public Listings menu in Hidden mode and gates the Public URL link", async () => {
    const { app } = await openShop();
    const shows = await topLevel(app, "Shows", 1);

    // Hidden mode removes Listings and category links from public nav while /listings still works.
    await app.submit(SITE_LISTINGS, { publicListingsMode: "hidden" });
    const homeHidden = await app.get("/");
    expect(homeHidden.status).toBe(200);
    expect(homeHidden.html).not.toContain(PUBLIC_URL_LINK);
    expect(homeHidden.html).not.toContain(`/category/${shows.slug}`);
    expect((await app.get("/listings")).status).toBe(200);
    expect((await app.get(SITE_LISTINGS)).html).toContain(PUBLIC_URL_LINK);

    // Top-level categories mode disables /listings and hides the Public URL link on Site > Listings.
    await app.submit(SITE_LISTINGS, { publicListingsMode: "categories" });
    expect((await app.get("/listings")).status).toBe(404);
    expect((await app.get(SITE_LISTINGS)).html).not.toContain(PUBLIC_URL_LINK);

    // Switching back to default restores both /listings and the Public URL link.
    await app.submit(SITE_LISTINGS, { publicListingsMode: "default" });
    expect((await app.get("/listings")).status).toBe(200);
    expect((await app.get(SITE_LISTINGS)).html).toContain(PUBLIC_URL_LINK);

    // Turning off the Site feature hides the Public URL link too.
    await app.submit("/admin/features/site", { enabled: null });
    expect((await app.get(SITE_LISTINGS)).html).not.toContain(PUBLIC_URL_LINK);
  });

  it("reads and updates intro, listing_mode, and public_listings_mode in one /api/admin/site-pages/listings call", async () => {
    const { api, app } = await openShop();

    const initial = await api.get(API_LISTINGS_PAGE);
    expect(initial.status).toBe(200);
    expect(initial.body).toEqual({
      page: {
        content: "",
        listing_mode: "text",
        name: "listings",
        public_listings_mode: "default",
      },
    });

    // Update all three fields together in one PUT.
    const updated = await api.put(API_LISTINGS_PAGE, {
      content: "Welcome to our listings.",
      listing_mode: "image",
      public_listings_mode: "hidden",
    });
    expect(updated.status).toBe(200);
    expect(updated.body).toEqual({
      page: {
        content: "Welcome to our listings.",
        listing_mode: "image",
        name: "listings",
        public_listings_mode: "hidden",
      },
    });

    // Partial update keeps omitted fields (including listing_mode).
    const partial = await api.put(API_LISTINGS_PAGE, {
      listing_mode: "text",
    });
    expect(partial.status).toBe(200);
    expect(partial.body).toEqual({
      page: {
        content: "Welcome to our listings.",
        listing_mode: "text",
        name: "listings",
        public_listings_mode: "hidden",
      },
    });
    const contentOnly = await api.put(API_LISTINGS_PAGE, {
      content: "Updated intro only.",
    });
    expect(contentOnly.status).toBe(200);
    expect(contentOnly.body).toEqual({
      page: {
        content: "Updated intro only.",
        listing_mode: "text",
        name: "listings",
        public_listings_mode: "hidden",
      },
    });

    // Validation & fixed-page refusals.
    expect(
      (await api.put(API_LISTINGS_PAGE, { listing_mode: "grid" })).status,
    ).toBe(400);
    expect(
      (await api.put(API_LISTINGS_PAGE, { public_listings_mode: "weird" }))
        .status,
    ).toBe(400);
    expect(
      (
        await api.put(API_LISTINGS_PAGE, {
          content: "x".repeat(MAX_TEXTAREA_LENGTH + 1),
        })
      ).status,
    ).toBe(400);
    expect((await api.put(API_LISTINGS_PAGE, { slug: "other" })).status).toBe(
      400,
    );
    expect((await api.post(API_LISTINGS_PAGE, { content: "x" })).status).toBe(
      400,
    );
    // single-assignment-ignore: the API client sends a DELETE request
    expect((await api.delete(API_LISTINGS_PAGE, {})).status).toBe(400);

    // Turning Categories off omits public_listings_mode from GET and refuses writes to it.
    await app.submit("/admin/features/categories", { enabled: null });
    const withoutCategories = await api.get(API_LISTINGS_PAGE);
    expect(withoutCategories.status).toBe(200);
    expect(withoutCategories.body).toEqual({
      page: {
        content: "Updated intro only.",
        listing_mode: "text",
        name: "listings",
      },
    });
    const blocked = await api.put(API_LISTINGS_PAGE, {
      public_listings_mode: "submenu",
    });
    expect(blocked.status).toBe(400);
    expect(blocked.body).toEqual({
      error: "public_listings_mode needs categories turned on",
    });

    // HTML form still saves intro and listingMode cleanly while Categories is off.
    const formOff = await app.submit(SITE_LISTINGS, {
      listingMode: "image",
      listingsIntroText: "Saved without categories",
    });
    expect(redirectPath(formOff)).toBe(SITE_LISTINGS);
    expect((await api.get(API_LISTINGS_PAGE)).body).toEqual({
      page: {
        content: "Saved without categories",
        listing_mode: "image",
        name: "listings",
      },
    });
  });

  it("allows editors to manage Site > Listings and refuses managers and signed-out visitors", async () => {
    await openShop();
    const editor = createApp(
      inProcess,
      (await createTestEditorSession()).cookie,
    );
    const manager = createApp(inProcess, await createTestManagerSession());
    const guest = createApp(inProcess);

    const editorPage = await editor.get(SITE_LISTINGS);
    expect(editorPage.status).toBe(200);
    expect(
      redirectPath(
        await editor.submit(SITE_LISTINGS, {
          listingMode: "image",
          listingsIntroText: "Editor welcome",
          publicListingsMode: "submenu",
        }),
      ),
    ).toBe(SITE_LISTINGS);
    const updated = await editor.get(SITE_LISTINGS);
    expect(updated.html).toContain("Editor welcome");
    expect(chosenRadio(updated.html, "listingMode")).toBe("image");
    expect(chosenRadio(updated.html, "publicListingsMode")).toBe("submenu");

    // Manager is refused on GET; signed-out visitor redirects to admin login.
    expect((await manager.get(SITE_LISTINGS)).status).toBe(403);
    const guestPage = await guest.get(SITE_LISTINGS);
    expect(guestPage.status).toBe(302);
    expect(guestPage.location).toBe(
      "/admin?return_url=%2Fadmin%2Fsite%2Flistings",
    );
  });
});
