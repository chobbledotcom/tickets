import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  REVIEW_ACTOR,
  reviewLinkTargets,
  scrapeEtsyReviews,
} from "#scripts/importers/etsy/reviews.ts";
import type {
  ItemLinkOption,
  ItemLinkTarget,
} from "#shared/item-links/target.ts";
import { answer, captureAnswer } from "./transport-support.ts";

/* jscpd:ignore-start -- static data, not code */
const options: ItemLinkOption[] = [
  { active: true, id: 1, label: "Bath Salts", type: "group" },
  { active: true, id: 2, label: "Etsy Shop", type: "page" },
  { active: true, id: 3, label: "Winter News", type: "news" },
  { active: true, id: 4, label: "Ab", type: "page" },
  { active: true, id: 5, label: "Luxury Spa Box", type: "listing" },
];
/* jscpd:ignore-end */

const keys = (targets: readonly ItemLinkTarget[]): string[] =>
  targets.map(({ id, kind }) => `${kind}:${id}`);

describe("Etsy review scrape", () => {
  test("reads reviews and drops run information", async () => {
    const { fetch: fetchFn, sent } = captureAnswer([
      { _type: "info", review_id: "info" },
      {
        listing_id: 123,
        listing_title: "Winter Box",
        rating: 5,
        review_id: 99,
        reviewed_at: "2026-11-01",
        reviewer_name: "Ada",
        text: " Lovely ",
      },
    ]);
    const reviews = await scrapeEtsyReviews({
      fetch: fetchFn,
      maxReviews: 20,
      shop: "southportbotanicals",
      token: "secret",
    });
    expect(reviews).toEqual([
      {
        listingId: "123",
        listingTitle: "Winter Box",
        rating: 5,
        reviewedAt: "2026-11-01",
        reviewerName: "Ada",
        reviewId: "99",
        text: "Lovely",
      },
    ]);
    expect(sent()?.url).toBe(
      `https://api.apify.com/v2/acts/${REVIEW_ACTOR}/run-sync-get-dataset-items?format=json`,
    );
    expect(JSON.parse(sent()?.body ?? "{}")).toEqual({
      maxReviews: 20,
      shops: ["southportbotanicals"],
      sort: "most_recent",
    });
  });

  test("keeps missing optional fields empty", async () => {
    const fetchFn = () =>
      Promise.resolve(
        answer([
          {
            listing_id: null,
            rating: null,
            review_id: 1,
            text: " ",
          },
        ]),
      );
    const reviews = await scrapeEtsyReviews({
      fetch: fetchFn as typeof fetch,
      maxReviews: 20,
      shop: "shop",
      token: "secret",
    });
    expect(reviews[0]).toEqual({
      listingId: null,
      listingTitle: null,
      rating: null,
      reviewedAt: null,
      reviewerName: null,
      reviewId: "1",
      text: null,
    });
  });

  test("refuses a review row without its required fields", async () => {
    const fetchFn = () => Promise.resolve(answer([{}]));
    await expect(
      scrapeEtsyReviews({
        fetch: fetchFn as typeof fetch,
        maxReviews: 20,
        shop: "shop",
        token: "secret",
      }),
    ).rejects.toThrow(/invalid review/);
  });

  test("refuses an answer that is not a review list", async () => {
    const fetchFn = () => Promise.resolve(answer({ reviews: [] }));
    await expect(
      scrapeEtsyReviews({
        fetch: fetchFn as typeof fetch,
        maxReviews: 20,
        shop: "shop",
        token: "secret",
      }),
    ).rejects.toThrow(/not return a list/);
  });

  test("refuses a dataset row that is not an object", async () => {
    const fetchFn = () => Promise.resolve(answer([1]));
    await expect(
      scrapeEtsyReviews({
        fetch: fetchFn as typeof fetch,
        maxReviews: 20,
        shop: "shop",
        token: "secret",
      }),
    ).rejects.toThrow(/invalid review/);
  });
});

describe("Etsy review links", () => {
  test("links the listing, its groups, and named content", () => {
    expect(
      keys(
        reviewLinkTargets({
          groupIds: [1, 1, 7],
          listingId: 5,
          options,
          text: "I found this on the Etsy Shop after the Winter News.",
        }),
      ),
    ).toEqual(["listing:5", "group:1", "group:7", "page:2", "news:3"]);
  });

  test("matches page names and ignores a short name", () => {
    expect(
      keys(
        reviewLinkTargets({
          groupIds: [],
          listingId: null,
          options,
          text: "I bought this from the Etsy Shop. Ab.",
        }),
      ),
    ).toEqual(["page:2"]);
  });
});
