/**
 * Black-box tests for Site > Listings (/admin/site/listings):
 * Listings intro text (replacing the default All listings heading on /listings),
 * Listing mode (text vs image gallery), and Category menu links.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { addTicket, openShop } from "#test/blackbox/categories-support.ts";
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
const MODE_ACTION = "/admin/site/listings/listing-mode";
const MENU_ACTION = "/admin/site/listings/category-menu";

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
  it("edits the Listings intro and replaces the default All listings heading on /listings", async () => {
    const { api, app } = await openShop();

    // Empty intro on an empty shop shows the empty-state note.
    const emptyDefault = await app.get("/listings");
    expect(emptyDefault.status).toBe(200);
    expect(emptyDefault.html).toContain("No listings listed.");

    // Custom intro renders on /listings even before any listing is on sale.
    const savedOnEmpty = await app.submit(
      SITE_LISTINGS,
      { listingsIntroText: "## Our Workshops\n\nPick a **session** below." },
      SITE_LISTINGS,
    );
    expect(redirectPath(savedOnEmpty)).toBe(SITE_LISTINGS);
    expect((await followed(app, savedOnEmpty)).html).toContain(
      "Listings page updated",
    );

    const emptyWithIntro = await app.get("/listings");
    expect(emptyWithIntro.html).toContain("<h2>Our Workshops</h2>");
    expect(emptyWithIntro.html).toContain("<strong>session</strong>");
    expect(emptyWithIntro.html).toContain("No listings listed.");

    // With a live listing, custom intro replaces the default All listings heading.
    await addTicket(api, "Summer Class");
    const liveWithIntro = await app.get("/listings");
    expect(liveWithIntro.html).toContain("<h2>Our Workshops</h2>");
    expect(liveWithIntro.html).toContain("Summer Class");
    expect(liveWithIntro.html).not.toContain("<h2>All listings</h2>");

    // Over-length intro is refused and keeps the saved intro.
    const tooLong = await app.submit(
      SITE_LISTINGS,
      { listingsIntroText: "x".repeat(MAX_TEXTAREA_LENGTH + 1) },
      SITE_LISTINGS,
    );
    expect((await followed(app, tooLong)).html).toContain(
      `${MAX_TEXTAREA_LENGTH} characters or fewer`,
    );
    expect((await app.get("/listings")).html).toContain(
      "<h2>Our Workshops</h2>",
    );

    // Clearing Listings intro restores the default All listings heading.
    const cleared = await app.submit(
      SITE_LISTINGS,
      { listingsIntroText: "" },
      SITE_LISTINGS,
    );
    expect(redirectPath(cleared)).toBe(SITE_LISTINGS);
    const liveDefault = await app.get("/listings");
    expect(liveDefault.html).toContain("<h2>All listings</h2>");
    expect(liveDefault.html).not.toContain("Our Workshops");
  });

  it("saves Listing mode and Category menu links, refuses invalid values, and leaves Settings clean", async () => {
    const { api, app } = await openShop();
    await addTicket(api, "Gallery Show");

    const page = await app.get(SITE_LISTINGS);
    expect(page.status).toBe(200);
    expect(chosenRadio(page.html, "listingMode")).toBe("text");
    expect(chosenRadio(page.html, "publicListingsMode")).toBe("default");

    // Old Settings pages no longer carry either form.
    const settingsPage = await app.get("/admin/settings");
    expect(settingsPage.html).not.toContain("public-listings-mode");
    const advancedPage = await app.get("/admin/settings-advanced");
    expect(advancedPage.html).not.toContain("listing-mode");

    // Switch Listing mode to image, verify gallery cards on /listings, then switch back.
    const toImage = await app.submit(
      SITE_LISTINGS,
      { listingMode: "image" },
      MODE_ACTION,
    );
    expect(redirectPath(toImage)).toBe(SITE_LISTINGS);
    expect((await followed(app, toImage)).html).toContain(
      "Listing mode set to image",
    );
    expect(
      chosenRadio((await app.get(SITE_LISTINGS)).html, "listingMode"),
    ).toBe("image");
    expect((await app.get("/listings")).html).toContain("card-grid");

    const toText = await app.submit(
      SITE_LISTINGS,
      { listingMode: "text" },
      MODE_ACTION,
    );
    expect((await followed(app, toText)).html).toContain(
      "Listing mode set to text",
    );
    expect((await app.get("/listings")).html).not.toContain("card-grid");

    // Switch Category menu links to submenu and back to default.
    const toSubmenu = await app.submit(
      SITE_LISTINGS,
      { publicListingsMode: "submenu" },
      MENU_ACTION,
    );
    expect((await followed(app, toSubmenu)).html).toContain(
      "Category menu links set to submenu",
    );
    expect(
      chosenRadio((await app.get(SITE_LISTINGS)).html, "publicListingsMode"),
    ).toBe("submenu");

    const toDefault = await app.submit(
      SITE_LISTINGS,
      { publicListingsMode: "default" },
      MENU_ACTION,
    );
    expect((await followed(app, toDefault)).html).toContain(
      "Category menu links set to default",
    );

    // Invalid and missing values are refused for both choices.
    for (const [action, field, expectedError, expectedSaved] of [
      [MODE_ACTION, "listingMode", "Invalid listing mode selection", "text"],
      [
        MENU_ACTION,
        "publicListingsMode",
        "Choose what the Listings link does.",
        "default",
      ],
    ] as const) {
      for (const badValue of ["nonsense", null]) {
        const sent = await app.submit(
          SITE_LISTINGS,
          { [field]: badValue },
          action,
        );
        expect((await followed(app, sent)).html).toContain(expectedError);
        expect(chosenRadio((await app.get(SITE_LISTINGS)).html, field)).toBe(
          expectedSaved,
        );
      }
    }
  });

  it("allows editors to manage Site > Listings and refuses managers and signed-out visitors", async () => {
    await openShop();
    const editor = createApp(
      inProcess,
      (await createTestEditorSession()).cookie,
    );
    const manager = createApp(inProcess, await createTestManagerSession());
    const guest = createApp(inProcess);

    // Editor sees the page and can save intro, mode, and category menu links.
    const editorPage = await editor.get(SITE_LISTINGS);
    expect(editorPage.status).toBe(200);
    expect(
      redirectPath(
        await editor.submit(
          SITE_LISTINGS,
          { listingsIntroText: "Editor welcome" },
          SITE_LISTINGS,
        ),
      ),
    ).toBe(SITE_LISTINGS);
    expect(
      redirectPath(
        await editor.submit(
          SITE_LISTINGS,
          { listingMode: "image" },
          MODE_ACTION,
        ),
      ),
    ).toBe(SITE_LISTINGS);
    expect(
      redirectPath(
        await editor.submit(
          SITE_LISTINGS,
          { publicListingsMode: "submenu" },
          MENU_ACTION,
        ),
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
