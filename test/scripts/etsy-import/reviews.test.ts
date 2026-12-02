import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  REVIEW_ACTOR,
  scrapeEtsyReviews,
} from "#scripts/etsy-import/reviews.ts";
import { answer, captureAnswer } from "./actor-support.ts";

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
    const [review] = await scrapeEtsyReviews({
      fetch: fetchFn as typeof fetch,
      maxReviews: 20,
      shop: "shop",
      token: "secret",
    });
    expect(review).toEqual({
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
    ).rejects.toThrow(/not return a list/);
  });
});
