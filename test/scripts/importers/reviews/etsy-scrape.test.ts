import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { scrapeEtsyReviews } from "#scripts/importers/reviews/etsy.ts";
import { reviewLinkTargets } from "#scripts/importers/reviews/etsy-links.ts";
import { etsyCollection } from "#scripts/importers/reviews/urls.ts";
import { callPaths } from "#test/scripts/importers/transport-support.ts";
import { itemOptions, reviewData, reviewRun, site } from "./etsy-support.ts";

const collectionOf = (shop: string): string => {
  const url = etsyCollection(shop);
  if (url === null) throw new Error("The test shop address is invalid.");
  return url;
};

const scrape = (
  dataset: unknown,
  shop = "SomeShop",
  statuses: readonly string[] = ["SUCCEEDED"],
  siteInput: Parameters<typeof site>[0] = {},
) => {
  const run = reviewRun(dataset, statuses);
  const api = site(siteInput);
  return {
    api,
    result: scrapeEtsyReviews(
      { collectionUrl: collectionOf(shop), maxReviews: 20 },
      {
        fetch: run.fetch,
        sleep: () => Promise.resolve(),
        token: "test-token",
      },
      api.transport,
    ),
    run,
  };
};

describe("Etsy review scrape", () => {
  it("skips run info before validation and polls until success", async () => {
    const { api, run, result } = scrape(
      [
        { _type: "info", rating: { ignored: true } },
        {
          ...reviewData(99),
          shop_name: "SouthportBotanicals",
          text: " Found through the Etsy Shop ",
        },
      ],
      "SomeShop",
      ["READY", "RUNNING", "SUCCEEDED"],
    );
    expect(await result).toEqual([
      {
        externalId: "99",
        fields: {
          date: "2026-11-01",
          name: "Ada",
          rating: 5,
          text: "Found through the Etsy Shop",
          url: "https://www.etsy.com/shop/SouthportBotanicals/reviews#review-99",
        },
        items: [
          { id: 5, kind: "listing" },
          { id: 1, kind: "group" },
          { id: 2, kind: "page" },
        ],
        row: 1,
      },
    ]);
    expect(run.calls).toHaveLength(6);
    expect(run.calls[0]?.body).toEqual({
      maxReviews: 20,
      shops: ["someshop"],
      sort: "most_recent",
    });
    expect(
      run.calls.every(
        ({ authorization }) => authorization === "Bearer test-token",
      ),
    ).toBe(true);
    expect(run.calls.map(({ path }) => path)).toContain(
      "/v2/acts/themineworks~etsy-reviews-scraper/runs?maxTotalChargeUsd=5&timeout=900",
    );
    expect(run.calls.at(-1)?.path).toBe(
      "/v2/datasets/dataset-1/items?clean=true&limit=20",
    );
    expect(callPaths(api.calls).toSorted()).toEqual(
      [
        "GET /api/admin/external-sources",
        "GET /api/admin/external-sources/2/links",
        "GET /api/admin/listings",
        "GET /api/admin/item-links",
      ].toSorted(),
    );
  });

  it("keeps an incomplete review as a skipped row", async () => {
    const { result } = scrape([
      { listing_id: null, rating: null, review_id: 1, text: " " },
    ]);
    expect(await result).toEqual([
      {
        externalId: "1",
        reason: "The review has no text, name, or date.",
        row: 1,
      },
    ]);
  });

  it("falls back to the handle from a supported Etsy shop address", async () => {
    for (const shop of [
      "SomeShop",
      "https://www.etsy.com/shop/SomeShop/reviews?ref=shop",
      "http://etsy.com/uk/shop/SomeShop/",
      "https://someshop.etsy.com/",
      "https://someshop.etsy.com/reviews",
    ]) {
      const { result } = scrape([reviewData(1)], shop);
      const [row] = await result;
      expect(row).toMatchObject({
        externalId: "1",
        fields: {
          url: "https://www.etsy.com/shop/someshop/reviews#review-1",
        },
        row: 1,
      });
    }
  });

  it("accepts null _type and shop_name fields from the review actor", async () => {
    const { result } = scrape([
      { ...reviewData(7), _type: null, shop_name: null },
    ]);
    expect(await result).toMatchObject([
      {
        externalId: "7",
        fields: {
          url: "https://www.etsy.com/shop/someshop/reviews#review-7",
        },
        row: 1,
      },
    ]);
  });

  it("refuses the dataset before reading reviews if a row is invalid", async () => {
    const { result } = scrape([reviewData(1), { review_id: "" }]);
    await expect(result).rejects.toThrow(/invalid review/);
  });

  it("keeps a review with no listing, an unknown listing, or a bad rating", async () => {
    const { result } = scrape(
      [
        { ...reviewData(1), listing_id: null, rating: 9 },
        { ...reviewData(2), listing_id: 999 },
        { ...reviewData(3), listing_id: 123 },
      ],
      "SomeShop",
      ["SUCCEEDED"],
      { listings: [] },
    );
    expect(await result).toMatchObject([
      {
        externalId: "1",
        fields: { rating: null },
        items: [{ id: 2, kind: "page" }],
      },
      {
        externalId: "2",
        fields: { rating: 5 },
        items: [{ id: 2, kind: "page" }],
      },
      {
        externalId: "3",
        fields: { rating: 5 },
        items: [
          { id: 5, kind: "listing" },
          { id: 2, kind: "page" },
        ],
      },
    ]);
  });

  it("refuses a collection address that is not Etsy", async () => {
    const api = site();
    await expect(
      scrapeEtsyReviews(
        { collectionUrl: "https://example.com/shop/SomeShop", maxReviews: 20 },
        { fetch: reviewRun([]).fetch, token: "test-token" },
        api.transport,
      ),
    ).rejects.toThrow("The Etsy collection address is invalid.");
  });

  it("refuses an Apify run that ends with another status", async () => {
    const { result } = scrape([], "SomeShop", ["FAILED"]);
    await expect(result).rejects.toThrow("Apify run run-1 ended with FAILED.");
  });

  it("the review run fake refuses an unexpected request", () => {
    const run = reviewRun([]);
    expect(() => run.fetch("https://example.com")).toThrow(
      "Unexpected Apify origin",
    );
    expect(() => run.fetch("https://api.apify.com/v2/unexpected")).toThrow(
      "Unexpected Apify request",
    );
  });

  it("links the listing, its groups, and named content", () => {
    expect(
      reviewLinkTargets({
        groupIds: [1, 1, 7],
        listingId: 5,
        options: [...itemOptions],
        text: "Bath Salts in Winter News from Etsy Shop. Ab is too short.",
      }),
    ).toEqual([
      { id: 5, kind: "listing" },
      { id: 1, kind: "group" },
      { id: 7, kind: "group" },
      { id: 2, kind: "page" },
      { id: 3, kind: "news" },
    ]);
  });
});
