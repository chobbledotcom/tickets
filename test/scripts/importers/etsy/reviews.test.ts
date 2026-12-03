import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import {
  REVIEW_ACTOR,
  refreshReviews,
  reviewLinkTargets,
  scrapeEtsyReviews,
} from "#scripts/importers/etsy/reviews.ts";
import type { AdminApiTransport } from "#shared/admin-api-client.ts";
import type {
  ItemLinkOption,
  ItemLinkTarget,
} from "#shared/item-links/target.ts";
import {
  answer,
  callPaths,
  scriptedTransport,
} from "#test/scripts/importers/transport-support.ts";
import {
  existingState,
  linkRow,
  listingRow,
  siteRoutes,
} from "./import-support.ts";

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

const START_RUN = `/v2/acts/${REVIEW_ACTOR}/runs`;
const RUN_STATUS = "/v2/actor-runs/run-1";
const RUN_DATASET = `${RUN_STATUS}/dataset`;
const DATASET_ITEMS = "/v2/datasets/dataset-1/items?clean=true";

const reviewRun = (
  dataset: unknown,
  statuses: readonly string[] = ["SUCCEEDED"],
) => {
  const status = statuses.values();
  const calls: {
    authorization: string | null;
    body: unknown;
    method: string | undefined;
    path: string;
  }[] = [];
  const fetch = (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.origin !== "https://api.apify.com") {
      throw new Error(`Unexpected Apify origin: ${url.origin}`);
    }
    const path = `${url.pathname}${url.search}`;
    // single-assignment-ignore: The fake records each request in order.
    calls.push({
      authorization: new Headers(init?.headers).get("authorization"),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      method: init?.method,
      path,
    });
    switch (path) {
      case START_RUN:
        return Promise.resolve(answer({ data: { id: "run-1" } }));
      case RUN_STATUS:
        return Promise.resolve(
          answer({ data: { status: status.next().value } }),
        );
      case RUN_DATASET:
        return Promise.resolve(answer({ data: { id: "dataset-1" } }));
      case DATASET_ITEMS:
        return Promise.resolve(answer(dataset));
      default:
        throw new Error(`Unexpected Apify request: ${path}`);
    }
  };
  return { calls, fetch: fetch as typeof globalThis.fetch };
};

const scrapeOptions = (dataset: unknown, shop = "SomeShop") => ({
  fetch: reviewRun(dataset).fetch,
  maxReviews: 20,
  shop,
  token: "test-token",
});

const reviewData = (id: number | string) => ({
  listing_id: 123,
  listing_title: "Luxury Spa Box",
  rating: 5,
  review_id: id,
  reviewed_at: "2026-11-01",
  reviewer_name: "Ada",
  text: "Found through the Etsy Shop",
});

describe("Etsy review scrape", () => {
  test("skips run info before validation and polls until success", async () => {
    const { calls, fetch } = reviewRun(
      [
        { _type: "info", rating: { ignored: true } },
        {
          ...reviewData(99),
          shop_name: "SouthportBotanicals",
          text: " Lovely ",
        },
      ],
      ["READY", "RUNNING", "SUCCEEDED"],
    );
    const sleeps: number[] = [];
    const reviews = await scrapeEtsyReviews({
      fetch,
      maxReviews: 20,
      pollIntervalMs: 3,
      shop: "southportbotanicals",
      sleep: (milliseconds) => {
        // single-assignment-ignore: Record each poll interval.
        sleeps.push(milliseconds);
        return Promise.resolve();
      },
      token: "test-token",
    });
    expect(reviews).toEqual([
      {
        listingId: "123",
        listingTitle: "Luxury Spa Box",
        rating: 5,
        reviewedAt: "2026-11-01",
        reviewerName: "Ada",
        reviewId: "99",
        shopName: "SouthportBotanicals",
        text: "Lovely",
      },
    ]);
    expect(sleeps).toEqual([3, 3]);
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      `POST ${START_RUN}`,
      `GET ${RUN_STATUS}`,
      `GET ${RUN_STATUS}`,
      `GET ${RUN_STATUS}`,
      `GET ${RUN_DATASET}`,
      `GET ${DATASET_ITEMS}`,
    ]);
    expect(
      calls.every(({ authorization }) => authorization === "Bearer test-token"),
    ).toBe(true);
    expect(calls[0]?.body).toEqual({
      maxReviews: 20,
      shops: ["southportbotanicals"],
      sort: "most_recent",
    });
  });

  test("keeps missing optional fields empty", async () => {
    const reviews = await scrapeEtsyReviews(
      scrapeOptions([
        { listing_id: null, rating: null, review_id: 1, text: " " },
      ]),
    );
    expect(reviews[0]).toEqual({
      listingId: null,
      listingTitle: null,
      rating: null,
      reviewedAt: null,
      reviewerName: null,
      reviewId: "1",
      shopName: "SomeShop",
      text: null,
    });
  });

  test("falls back to the handle from a supported Etsy shop address", async () => {
    const inputs = [
      ["SomeShop", "SomeShop"],
      ["https://www.etsy.com/shop/SomeShop/reviews?ref=shop", "SomeShop"],
      ["http://etsy.com/uk/shop/SomeShop/", "SomeShop"],
      ["https://someshop.etsy.com/", "someshop"],
      ["https://someshop.etsy.com/reviews", "someshop"],
    ] as const;
    for (const [shop, expected] of inputs) {
      const [row] = await scrapeEtsyReviews(
        scrapeOptions([{ review_id: "1" }], shop),
      );
      expect(row?.shopName).toBe(expected);
    }
  });

  for (const shop of [
    "Not a shop address",
    "ftp://www.etsy.com/shop/SomeShop",
    "https://seller@www.etsy.com/shop/SomeShop",
    "https://:secret@www.etsy.com/shop/SomeShop",
    "https://www.etsy.com:8443/shop/SomeShop",
    "https://example.com/shop/SomeShop",
    "https://www.etsy.com/listing/123",
    "https://someshop.etsy.com/listing/123",
    "https://eu.someshop.etsy.com/",
  ]) {
    test(`does not take a shop name from ${shop}`, async () => {
      await expect(
        scrapeEtsyReviews(scrapeOptions([{ review_id: "1" }], shop)),
      ).rejects.toThrow(/no Etsy shop name/);
    });
  }

  test("refuses malformed review rows and identities", async () => {
    const invalid = [
      {},
      1,
      { _type: "error" },
      { review_id: "" },
      { review_id: "not-an-id" },
      { review_id: 1.5 },
      { review_id: Number.MAX_SAFE_INTEGER + 1 },
      { listing_id: "wrong", review_id: "1" },
      { review_id: "1", shop_name: "../SomeShop" },
      { review_id: "1", text: 123 },
    ];
    for (const row of invalid) {
      await expect(scrapeEtsyReviews(scrapeOptions([row]))).rejects.toThrow(
        /invalid review/,
      );
    }
  });

  test("refuses an answer that is not a review list", async () => {
    await expect(
      scrapeEtsyReviews(scrapeOptions({ reviews: [] })),
    ).rejects.toThrow(/not return a list/);
  });

  test("does not read the dataset of a failed run", async () => {
    const endings = [
      ["TIMING-OUT", "TIMED-OUT"],
      ["ABORTING", "ABORTED"],
    ] as const;
    for (const statuses of endings) {
      const { calls, fetch } = reviewRun([], statuses);
      await expect(
        scrapeEtsyReviews({
          fetch,
          maxReviews: 20,
          shop: "SomeShop",
          sleep: () => Promise.resolve(),
          token: "test-token",
        }),
      ).rejects.toThrow(`Apify run run-1 ended with ${statuses[1]}.`);
      expect(calls.map(({ path }) => path)).toEqual([
        START_RUN,
        RUN_STATUS,
        RUN_STATUS,
      ]);
    }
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

const storedReview = (id: number, url: string | null) => ({
  date: "2026-11-01",
  id,
  items: [],
  name: "Ada",
  rating: 5,
  text: "Lovely",
  url,
});

const POST_REVIEW = "POST /api/admin/reviews";

const reviewSite = (
  stored: readonly unknown[] = [],
  links = [linkRow("123", 5)],
) => {
  const reviews = [...stored];
  return scriptedTransport({
    ...siteRoutes(
      existingState({
        links,
        listings: [{ ...listingRow(5, "Luxury Spa Box"), group_ids: [1] }],
      }),
    ),
    "GET /api/admin/item-links": () => ({ "item-links": options }),
    "GET /api/admin/reviews": () => ({ reviews }),
    [POST_REVIEW]: (body) => {
      const review = {
        ...(body as Record<string, unknown>),
        id: reviews.length + 1,
      };
      // single-assignment-ignore: The fake remembers the created review for the next run.
      reviews.push(review);
      return { review };
    },
  });
};

const runReviews = (
  transport: AdminApiTransport,
  rows: readonly unknown[],
  shop: string,
  plan = false,
) =>
  refreshReviews({
    deps: { fetch: reviewRun(rows).fetch, token: "test-token", transport },
    options: {
      command: "reviews",
      maxReviews: 20,
      plan,
      shop,
      tokenFile: null,
    },
  });

describe("Etsy review import", () => {
  test("deduplicates legacy and current Etsy URLs, in-run and on rerun", async () => {
    using logged = stub(console, "log", () => {});
    const site = reviewSite([
      storedReview(1, "https://www.etsy.com/shop/OldShop/reviews#review-1"),
      storedReview(2, "https://www.etsy.com/shop/shop/reviews#review-2"),
      storedReview(
        3,
        "https://www.etsy.com.example.com/shop/NewShop/reviews#review-3",
      ),
      storedReview(4, "https://www.etsy.com/listing/3#review-3"),
      storedReview(5, null),
      storedReview(6, "https://www.etsy.com/shop/NewShop/reviews#review-03"),
      storedReview(7, "https://www.etsy.com/shop/NewShop/reviews#comment-3"),
    ]);
    const rows = [1, 2, 3, "3"].map((id) => ({
      ...reviewData(id),
      shop_name: "NewShop",
    }));
    expect(
      await runReviews(site.transport, rows, "https://newshop.etsy.com"),
    ).toBe(0);
    expect(
      await runReviews(
        site.transport,
        [reviewData(3)],
        "https://www.etsy.com/shop/NewShop/reviews",
      ),
    ).toBe(0);

    const posts = site.calls.filter(
      ({ method, path }) => `${method} ${path}` === POST_REVIEW,
    );
    expect(posts.map(({ body }) => body)).toEqual([
      {
        date: "2026-11-01",
        items: [
          { item_id: 5, item_type: "listing" },
          { item_id: 1, item_type: "group" },
          { item_id: 2, item_type: "page" },
        ],
        name: "Ada",
        rating: 5,
        text: "Found through the Etsy Shop",
        url: "https://www.etsy.com/shop/NewShop/reviews#review-3",
      },
    ]);
    expect(logged.calls.map(({ args }) => JSON.parse(String(args[0])))).toEqual(
      [
        {
          rows: [
            { etsyId: "1", status: "existing" },
            { etsyId: "2", status: "existing" },
            { etsyId: "3", reviewId: 8, status: "created" },
            { etsyId: "3", status: "existing" },
          ],
          summary: { created: 1, errors: 0, existing: 3, wouldCreate: 0 },
        },
        {
          rows: [{ etsyId: "3", status: "existing" }],
          summary: { created: 0, errors: 0, existing: 1, wouldCreate: 0 },
        },
      ],
    );
  });

  test("writes reviews without a matching listing or listing groups", async () => {
    using _logged = stub(console, "log", () => {});
    const site = reviewSite([], [linkRow("456", 6)]);
    const review = {
      ...reviewData(1),
      listing_id: null,
      listing_title: null,
      text: "Lovely gift",
    };
    const rows = [
      review,
      { ...review, listing_id: 999, review_id: 2 },
      {
        ...review,
        listing_id: 456,
        listing_title: "Winter News",
        review_id: 3,
      },
    ];
    expect(await runReviews(site.transport, rows, "NewShop")).toBe(0);

    const body = {
      date: "2026-11-01",
      items: [],
      name: "Ada",
      rating: 5,
      text: "Lovely gift",
    };
    const url = "https://www.etsy.com/shop/NewShop/reviews#review-";
    const posts = site.calls.filter(
      ({ method, path }) => `${method} ${path}` === POST_REVIEW,
    );
    expect(posts.map((post) => post.body)).toEqual([
      { ...body, url: `${url}1` },
      { ...body, url: `${url}2` },
      {
        ...body,
        items: [
          { item_id: 6, item_type: "listing" },
          { item_id: 3, item_type: "news" },
        ],
        url: `${url}3`,
      },
    ]);
  });

  test("plans one create per ID and reports incomplete reviews", async () => {
    using logged = stub(console, "log", () => {});
    const site = reviewSite();
    expect(
      await runReviews(
        site.transport,
        [reviewData("1"), reviewData(1), { review_id: "2" }],
        "NewShop",
        true,
      ),
    ).toBe(1);
    expect(callPaths(site.calls)).not.toContain(POST_REVIEW);
    expect(JSON.parse(String(logged.calls[0]?.args[0]))).toEqual({
      rows: [
        { etsyId: "1", status: "would-create" },
        { etsyId: "1", status: "existing" },
        {
          error: "The review has no text, name, or date.",
          etsyId: "2",
          status: "error",
        },
      ],
      summary: { created: 0, errors: 1, existing: 1, wouldCreate: 1 },
    });
  });

  test("refuses the dataset before creating any review if a row is invalid", async () => {
    const site = reviewSite();
    await expect(
      runReviews(site.transport, [reviewData(1), { review_id: "" }], "NewShop"),
    ).rejects.toThrow(/invalid review/);
    expect(callPaths(site.calls)).not.toContain(POST_REVIEW);
  });
});
