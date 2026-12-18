import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { Owner } from "#scripts/preview/configure.ts";
import {
  PREVIEW_ATTENDEES,
  PREVIEW_CATEGORIES,
  PREVIEW_GROUP,
  PREVIEW_HOME,
  PREVIEW_IMAGES,
  PREVIEW_LISTING,
  PREVIEW_LISTINGS,
  PREVIEW_LISTINGS_PAGE,
  PREVIEW_PAGE,
  PREVIEW_REVIEWS,
} from "#scripts/preview/fixtures.ts";
import { PREVIEW_HIRES } from "#scripts/preview/hires.ts";
import { seedSite } from "#scripts/preview/seed.ts";
import { createSiteClient } from "#scripts/preview/site-client.ts";
import {
  PREVIEW_STOCK_ACCESSORIES,
  PREVIEW_STOCK_ITEMS,
  PREVIEW_STOCK_LISTINGS,
  PREVIEW_STOCK_LOCATIONS,
} from "#scripts/preview/warehouse-fixtures.ts";
import { serviceExamples } from "#shared/admin-api-example/service-fixtures.ts";
import { ADMIN_FEATURES } from "#shared/admin-features.ts";
import { itemAt } from "#shared/required-value.ts";
import { type FakeSeedOptions, fakeSeedSite } from "./fake-seed-site.ts";
import { expectWarehouseStatuses, seedLines } from "./seed-lines.ts";

const OWNER: Owner = { password: "pw", username: "owner" };
const PACE = {
  attempts: 1,
  delayMs: 0,
  sleep: () => Promise.resolve(),
};

const CREATED_LINES = seedLines("created");
const KEPT_LINES = seedLines("kept");

const run = async (options: FakeSeedOptions = {}) => {
  const site = fakeSeedSite(options);
  const client = createSiteClient("https://site.example", site.send);
  const retry = () => seedSite(client, OWNER, PACE);
  return { result: await retry(), retry, site };
};

/** Check that a wait for the update lock ends with growing quiet gaps, then
 * the seed creates every record. */
const expectWaitsThenSeeds = async (
  options: FakeSeedOptions,
  expectedWaits: number[] = [7],
) => {
  const site = fakeSeedSite(options);
  const waits: number[] = [];
  const pace = {
    attempts: expectedWaits.length + 1,
    delayMs: 7,
    sleep: (ms: number) => {
      // single-assignment-ignore: test log collects waits
      waits.push(ms);
      return Promise.resolve();
    },
  };

  expect(
    await seedSite(
      createSiteClient("https://site.example", site.send),
      OWNER,
      pace,
    ),
  ).toEqual({ ok: true, value: CREATED_LINES });
  expect(waits).toEqual(expectedWaits);
};

describe("seedSite", () => {
  it("turns on every feature and creates the example records", async () => {
    const { result, site } = await run();

    expect(result).toEqual({ ok: true, value: CREATED_LINES });
    expect(site.features.size).toBe(ADMIN_FEATURES.length);
    expect(site.features.has("categories")).toBe(true);
    const group = site.groups[0];
    const listing = site.listings[0];
    expect(group?.name).toBe(PREVIEW_GROUP.name);
    expect(listing?.name).toBe(PREVIEW_LISTING.name);
    expect(listing?.group_ids).toEqual([group?.id]);
    const liveMusic = site.categories[0];
    expect(site.categories.map((category) => category.name)).toEqual(
      PREVIEW_CATEGORIES.map((category) => category.name),
    );
    expect(site.categories).toMatchObject([
      {
        description: PREVIEW_CATEGORIES[0].description,
        group_ids: [group?.id],
        listing_ids: [listing?.id],
        parent_category_id: null,
      },
      {
        description: PREVIEW_CATEGORIES[1].description,
        group_ids: [],
        listing_ids: [],
        parent_category_id: null,
      },
      {
        description: PREVIEW_CATEGORIES[2].description,
        group_ids: [],
        listing_ids: [listing?.id],
        parent_category_id: liveMusic?.id,
      },
    ]);
    expect(site.listingsPage).toEqual({
      content: PREVIEW_LISTINGS_PAGE.content,
      listing_mode: "image",
      public_listings_mode: PREVIEW_LISTINGS_PAGE.public_listings_mode,
    });
    expect(site.pages.map((page) => page.name)).toEqual([PREVIEW_PAGE.name]);
    expect(site.pages[0]?.content).toBe(PREVIEW_PAGE.content);
    expect(site.listings[0]?.description).toBe(PREVIEW_LISTING.description);
    expect(site.listings[0]?.location).toBe(PREVIEW_LISTING.location);
    expect(site.homeContent).toBe(PREVIEW_HOME.content);
    expect(site.pageItems).toEqual([
      { listingId: listing?.id, pageId: site.pages[0]?.id },
    ]);
    expect(site.images.map((image) => image.name)).toEqual(
      PREVIEW_IMAGES.map(({ body }) => body.name),
    );
    expect(site.images[0]?.items).toEqual([
      { item_id: listing?.id, item_type: "listing" },
      { item_id: site.items[0]?.id, item_type: "stock_item" },
    ]);
    expect(site.images[1]?.items).toEqual([
      { item_id: group?.id, item_type: "group" },
      { item_id: listing?.id, item_type: "listing" },
      { item_id: site.pages[0]?.id, item_type: "page" },
    ]);
    expect(site.attendees.map((attendee) => attendee.name)).toEqual(
      [...PREVIEW_ATTENDEES, ...PREVIEW_HIRES].map((person) => person.name),
    );
    expect(site.reviews.map((review) => review.name)).toEqual(
      PREVIEW_REVIEWS.map((review) => review.name),
    );
    for (const review of site.reviews) {
      expect(review?.items).toEqual([
        { item_id: listing?.id, item_type: "listing" },
        { item_id: group?.id, item_type: "group" },
      ]);
    }
    // Each multi-record collection is listed once, not once per item.
    for (const path of [
      "categories",
      "images",
      "reviews",
      `listings/${listing?.id}/attendees`,
      "stock-locations",
      "stock-items",
    ]) {
      const request = `GET /api/admin/${path}`;
      expect(site.calls.filter((call) => call === request)).toHaveLength(1);
    }
    expectWarehouseStatuses(site);
    expect(site.holds).toMatchObject([
      { held_for: "Morgan Bell", outcome: "open", quantity: 1 },
      { held_for: "Bob", last_day: "2027-01-02", outcome: "open", quantity: 1 },
      {
        held_for: "Alice",
        last_day: "2027-01-03",
        outcome: "open",
        quantity: 2,
      },
      { allocation_id: 1, held_for: "Sam Rivera", outcome: "transferred" },
    ]);
    const skuByItemId = new Map(site.items.map((item) => [item.id, item.sku]));
    const nameByListingId = new Map(
      site.listings.map((row) => [row.id, row.name]),
    );
    expect(
      site.listingLinks.map((link) => [
        skuByItemId.get(link.stock_item_id),
        nameByListingId.get(link.listing_id),
        link.quantity_required,
      ]),
    ).toEqual(
      PREVIEW_STOCK_LISTINGS.map(
        ({ itemSku, listingName, quantityRequired }) => [
          itemSku,
          listingName,
          quantityRequired,
        ],
      ),
    );
    expect(site.transitions.map(({ event, kind }) => [kind, event])).toEqual([
      ...PREVIEW_STOCK_ITEMS.flatMap(({ events }) =>
        events.map((event) => ["item", event]),
      ),
      ...PREVIEW_STOCK_LOCATIONS.flatMap(({ events }) =>
        events.map((event) => ["location", event]),
      ),
    ]);
    const examples = serviceExamples(
      itemAt(site.listings, 1, "Missing second listing").id,
    );
    expect(site.servicingEvents).toMatchObject(
      examples.map(({ event }) => event),
    );
    expect(site.servicingCosts).toMatchObject(
      examples.flatMap(({ costs }, index) =>
        costs(itemAt(site.servicingEvents, index, "Missing service event").id),
      ),
    );
  });

  it("keeps unchanged records on a later run and replays cost receipts", async () => {
    const { result, retry, site } = await run();
    expect(result).toEqual({ ok: true, value: CREATED_LINES });
    const callsAfterFirst = site.calls.length;
    expect(await retry()).toEqual({ ok: true, value: KEPT_LINES });
    const secondRunCalls = site.calls.slice(callsAfterFirst);
    const writesAndServices = secondRunCalls.filter(
      (call) =>
        call.includes("/service-") ||
        call.startsWith("POST /api/") ||
        call.startsWith("POST /admin/features/") ||
        call.startsWith("PUT ") ||
        call.includes("/transition"),
    );
    expect(writesAndServices).toEqual([
      "GET /api/admin/service-events",
      "POST /api/admin/service-costs",
      "POST /api/admin/service-costs",
    ]);
    expect(site.groups).toHaveLength(1);
    expect(site.listings).toHaveLength(PREVIEW_LISTINGS.length);
    expect(site.categories).toHaveLength(PREVIEW_CATEGORIES.length);
    expect(site.pages).toHaveLength(1);
    expect(site.pageItems).toHaveLength(1);
    expect(site.attendees).toHaveLength(
      PREVIEW_ATTENDEES.length + PREVIEW_HIRES.length,
    );
    expect(site.reviews).toHaveLength(PREVIEW_REVIEWS.length);
    expect(site.locations).toHaveLength(PREVIEW_STOCK_LOCATIONS.length);
    expect(site.items).toHaveLength(PREVIEW_STOCK_ITEMS.length);
    expect(site.servicingEvents).toHaveLength(2);
    expect(site.servicingCosts).toHaveLength(2);
  });

  it("resumes a failed return without a second hire or check-out", async () => {
    const options = { refuseReturn: true };
    const { result, retry, site } = await run(options);
    expect(result).toEqual({
      error: "Nora Lane: LED-03: return refused (status 409)",
      ok: false,
    });
    const first = site.calls.length;
    Object.assign(options, { refuseReturn: false });
    expect((await retry()).ok).toBe(true);
    expect(
      site.calls.slice(first).filter((call) => call.endsWith("/transition")),
    ).toHaveLength(1);
    expect(site.attendees).toHaveLength(
      PREVIEW_ATTENDEES.length + PREVIEW_HIRES.length,
    );
    expect(await retry()).toEqual({ ok: true, value: KEPT_LINES });
  });

  it("updates existing listing text, categories, page text, and image links when they drifted", async () => {
    const { retry, site } = await run();
    // Simulate an older preview whose copy, categories, and image links drifted.
    // single-assignment-ignore: test mutates fake state to simulate drift
    site.listings[0]!.description = "Old description";
    // single-assignment-ignore: test mutates fake state to simulate drift
    site.categories[0]!.listing_ids = [];
    // single-assignment-ignore: test mutates fake state to simulate drift
    site.categories[2]!.description = "Old category copy";
    // single-assignment-ignore: test mutates fake state to simulate drift
    site.pages[0]!.content = "Old page body";
    // single-assignment-ignore: test mutates fake state to simulate drift
    site.images[1]!.items = [];
    // single-assignment-ignore: test restores an older preview layout
    site.listingsPage.listing_mode = "text";

    expect(await retry()).toEqual({
      ok: true,
      value: seedLines("kept", {
        categories: [
          `Category ${PREVIEW_CATEGORIES[0].name} updated.`,
          `Category ${PREVIEW_CATEGORIES[1].name} kept.`,
          `Category ${PREVIEW_CATEGORIES[2].name} updated.`,
        ],
        images: [
          `Image ${PREVIEW_IMAGES[0].body.name} kept.`,
          `Image ${PREVIEW_IMAGES[1].body.name} linked.`,
        ],
        listingsPage: "Listings page set.",
        listingTexts: PREVIEW_LISTINGS.map((row, index) =>
          index === 0
            ? `Listing ${row.name} text set.`
            : `Listing ${row.name} text kept.`,
        ),
        pageText: "About page text set.",
      }),
    });
    expect(site.listingsPage.listing_mode).toBe("image");
    expect(site.listings[0]?.description).toBe(PREVIEW_LISTING.description);
    expect(site.categories[0]?.listing_ids).toEqual([site.listings[0]?.id]);
    expect(site.categories[2]?.description).toBe(
      PREVIEW_CATEGORIES[2].description,
    );
    expect(site.pages[0]?.content).toBe(PREVIEW_PAGE.content);
    expect(site.images[1]?.items).toEqual([
      { item_id: site.groups[0]?.id, item_type: "group" },
      { item_id: site.listings[0]?.id, item_type: "listing" },
      { item_id: site.pages[0]?.id, item_type: "page" },
    ]);
  });

  it("stops when the site is not ready", async () => {
    const { result, site } = await run({ setupAnswers: [503] });

    expect(result).toEqual({
      error: "The site gave no answer after 1 tries (status 503).",
      ok: false,
    });
    expect(site.features.size).toBe(0);
    expect(site.groups).toEqual([]);
  });

  it("waits while the site is updating, then seeds", () =>
    expectWaitsThenSeeds({ updateModeFirst: 1 }));

  it("stops when the update lock stays up", async () => {
    const { result, site } = await run({ updateModeFirst: 1 });

    expect(result).toEqual({
      error: "Enabling the site feature was refused. The site answered 503.",
      ok: false,
    });
    expect(site.features.size).toBe(0);
  });

  it("waits while the update page shows, then seeds", () =>
    expectWaitsThenSeeds({ updateTextFirst: 3 }, [7, 14, 21]));

  it("stops when the update page stays", async () => {
    const { result, site } = await run({ updateTextFirst: 1 });

    expect(result).toEqual({
      error:
        "Enabling the site feature was refused. The site is being updated.",
      ok: false,
    });
    expect(site.features.size).toBe(0);
  });

  it("stops when the owner login is refused", async () => {
    const { result, site } = await run({ loginRefused: true });

    expect(result).toEqual({
      error:
        "The owner login was refused. The site answered 302 to /admin/login?flash=x.",
      ok: false,
    });
    expect(site.features.size).toBe(0);
  });

  it("keeps a feature that a saved record already carries on", async () => {
    const { result, site } = await run({ inUseFeature: "attributes" });

    expect(result).toEqual({ ok: true, value: CREATED_LINES });
    expect(site.features.has("attributes")).toBe(false);
    expect(site.groups).toHaveLength(1);
  });

  it("stops at the first feature that the site refuses", async () => {
    const { result, site } = await run({ refuseFeature: "questions" });

    expect(result).toEqual({
      error:
        "Enabling the questions feature was refused. The site answered 400.",
      ok: false,
    });
    expect(site.features.has("site")).toBe(true);
    expect(site.features.has("questions")).toBe(false);
    expect(site.groups).toEqual([]);
  });

  it("reports a refused record create", async () => {
    const { result } = await run({ refuseCreate: "listing" });

    expect(result).toEqual({
      error: `${PREVIEW_LISTING.name}: listing refused (status 500)`,
      ok: false,
    });
  });

  it("reports a refused image link update with the image name", async () => {
    const { result } = await run({ refuseUpdate: "image" });

    expect(result).toEqual({
      error: `${PREVIEW_IMAGES[0].body.name}: image update refused (status 500)`,
      ok: false,
    });
  });

  it("reports a refused home page read", async () => {
    const { result } = await run({ refuseHomeRead: true });

    expect(result).toEqual({
      error: "Reading the home page answered 500.",
      ok: false,
    });
  });

  it("reports a refused home page write", async () => {
    const { result } = await run({ refuseHomeWrite: true });

    expect(result).toEqual({
      error: "Setting the home page text answered 500.",
      ok: false,
    });
  });

  it("reports a refused category create and listings page read or write", async () => {
    expect((await run({ refuseCreate: "category" })).result).toEqual({
      error: `${PREVIEW_CATEGORIES[0].name}: category refused (status 500)`,
      ok: false,
    });
    expect((await run({ refuseListingsRead: true })).result).toEqual({
      error: "Reading the listings page answered 500.",
      ok: false,
    });
    expect((await run({ refuseListingsWrite: true })).result).toEqual({
      error: "Setting the listings page answered 500.",
      ok: false,
    });
  });

  it("reports a refused page item link", async () => {
    const { result } = await run({ refusePageItem: true });

    expect(result).toEqual({
      error: "Linking the listing to the about page answered 400.",
      ok: false,
    });
  });

  it("reports a review answer that lost a link", async () => {
    const { result } = await run({ dropReviewGroupLink: true });

    expect(result).toEqual({
      error: `${PREVIEW_REVIEWS[0].name}: The review answer did not keep both links.`,
      ok: false,
    });
  });

  it("reports a refused warehouse create with its path", async () => {
    const refusedLocation = await run({ refuseCreate: "location" });
    expect(refusedLocation.result).toEqual({
      error: `${PREVIEW_STOCK_LOCATIONS[0].path}: location refused (status 500)`,
      ok: false,
    });
  });

  it("reports a refused location move or kit link", async () => {
    const firstMovedLocation = PREVIEW_STOCK_LOCATIONS.find(
      ({ events }) => events.length > 0,
    );
    const refusedLocationMove = await run({ refuseTransition: "location" });
    expect(refusedLocationMove.result).toEqual({
      error: `${firstMovedLocation?.path}: location transition refused (status 409)`,
      ok: false,
    });

    const firstLink = PREVIEW_STOCK_ACCESSORIES[0];
    const refusedKitLink = await run({ refuseAttachAccessory: true });
    expect(refusedKitLink.result).toEqual({
      error: `${firstLink.parentSku} -> ${firstLink.accessorySku}: kit link refused (status 409)`,
      ok: false,
    });
  });

  it("finishes status moves before a refused listing link and attaches it on retry", async () => {
    const firstListingLink = PREVIEW_STOCK_LISTINGS[0];
    const options = { refuseAttachListing: true };
    const { result, retry, site } = await run(options);
    expect(result).toEqual({
      error: `${firstListingLink.itemSku} -> ${firstListingLink.listingName}: listing link refused (status 409)`,
      ok: false,
    });
    expectWarehouseStatuses(site);
    expect(site.listingLinks).toEqual([]);
    // single-assignment-ignore: the test clears the simulated refusal
    options.refuseAttachListing = false;
    expect((await retry()).ok).toBe(true);
    expectWarehouseStatuses(site);
    expect(site.listingLinks).toHaveLength(PREVIEW_STOCK_LISTINGS.length);
    expect(await retry()).toEqual({ ok: true, value: KEPT_LINES });
  });
});
