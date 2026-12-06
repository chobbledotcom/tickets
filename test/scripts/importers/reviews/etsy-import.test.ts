import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { etsyLegacyLinks } from "#scripts/importers/reviews/etsy.ts";
import { runReviewImport } from "#scripts/importers/reviews/import.ts";
import {
  options,
  sourceBase,
} from "#test/scripts/importers/reviews/support.ts";
import {
  callBody,
  callPaths,
  type Routes,
} from "#test/scripts/importers/transport-support.ts";
import {
  date,
  etsyListingSource,
  etsyReviewSource,
  listingLink,
  listingRow,
  reviewData,
  reviewLink,
  reviewRun,
  site,
  storedReview,
} from "./etsy-support.ts";

const reviewBase = "/api/admin/reviews";

const imported = (
  transport: Parameters<typeof runReviewImport>[1]["transport"],
  dataset: unknown,
  plan = false,
) => {
  const run = reviewRun(dataset);
  return runReviewImport(options("etsy", { plan }), {
    fetch: run.fetch,
    sleep: () => Promise.resolve(),
    token: "test-token",
    transport,
  });
};

const createRoutes = (source = etsyReviewSource()) => ({
  [`POST ${sourceBase}`]: () => ({ source }),
  [`POST ${reviewBase}`]: (sent: unknown) => ({
    review: { ...storedReview(8, null), ...(sent as object) },
  }),
});

const legacyUrl = "https://www.etsy.com/shop/OldShop/reviews#review-1";

const legacySite = (overrides: Routes = {}) =>
  site(
    {
      reviews: [storedReview(1, legacyUrl, "Old words")],
      sources: [etsyListingSource, etsyReviewSource()],
    },
    overrides,
  );

describe("Etsy review import", () => {
  test("creates the source and links the listing, groups, and named page", async () => {
    const body = {
      date,
      external_id: "1",
      external_source_id: 3,
      items: [
        { item_id: 5, item_type: "listing" },
        { item_id: 1, item_type: "group" },
        { item_id: 2, item_type: "page" },
      ],
      name: "Ada",
      rating: 5,
      text: "Found through the \\*Etsy Shop\\*",
      url: "https://www.etsy.com/shop/someshop/reviews#review-1",
    };
    const api = site({ sources: [etsyListingSource] }, createRoutes());
    const report = await imported(api.transport, [
      { ...reviewData(1), text: "Found through the *Etsy Shop*" },
    ]);
    expect(callPaths(api.calls)).toContain(`POST ${sourceBase}`);
    expect(callBody(api.calls, `POST ${sourceBase}`)).toEqual({
      name: "Etsy reviews",
      url_pattern: etsyReviewSource().url_pattern,
    });
    expect(report.source).toEqual({
      id: 3,
      name: "Etsy reviews",
      status: "created",
    });
    expect(callBody(api.calls, `POST ${reviewBase}`)).toEqual(body);
    expect(report.rows).toEqual([
      { externalId: "1", reviewId: 8, row: 1, status: "created" },
    ]);
    expect(report.summary).toMatchObject({ created: 1, errors: 0 });
  });

  test("links a legacy review by its Etsy URL and updates it", async () => {
    const api = legacySite({
      [`POST ${sourceBase}/3/links`]: () => ({
        link: reviewLink("1", 1),
      }),
      [`PUT ${reviewBase}/1`]: (sent) => ({
        review: { ...storedReview(1, legacyUrl), ...(sent as object) },
      }),
    });
    const report = await imported(api.transport, [reviewData(1)]);
    expect(callBody(api.calls, `POST ${sourceBase}/3/links`)).toEqual({
      external_id: "1",
      link_id: 1,
      link_type: "review",
    });
    expect(callBody(api.calls, `PUT ${reviewBase}/1`)).toEqual({
      items: [
        { item_id: 5, item_type: "listing" },
        { item_id: 1, item_type: "group" },
        { item_id: 2, item_type: "page" },
      ],
      text: "Found through the Etsy Shop",
      url: "https://www.etsy.com/shop/someshop/reviews#review-1",
    });
    expect(report.rows).toEqual([
      { externalId: "1", reviewId: 1, row: 1, status: "updated" },
    ]);
  });

  test("plans the legacy link without writing Tickets", async () => {
    const api = legacySite();
    const report = await imported(api.transport, [reviewData(1)], true);
    expect(report.rows).toEqual([
      {
        externalId: "1",
        note: "This review has no external link yet.",
        reviewId: 1,
        row: 1,
        status: "would-update",
      },
    ]);
    expect(api.calls.every(({ method }) => method === "GET")).toBe(true);
  });

  test("writes a review without a matching listing or groups", async () => {
    const api = site(
      { listingLinks: [], listings: [listingRow] },
      createRoutes(),
    );
    await imported(api.transport, [
      {
        ...reviewData(1),
        listing_id: null,
        listing_title: null,
        text: "Lovely gift",
      },
    ]);
    expect(callBody(api.calls, `POST ${reviewBase}`)).toEqual({
      date,
      external_id: "1",
      external_source_id: 3,
      name: "Ada",
      rating: 5,
      text: "Lovely gift",
      url: "https://www.etsy.com/shop/someshop/reviews#review-1",
    });
  });

  test("links no legacy review without a source", async () => {
    const api = site();
    await expect(
      etsyLegacyLinks({
        links: [],
        plan: false,
        reviews: [],
        source: null,
        transport: api.transport,
      }),
    ).resolves.toEqual([]);
  });

  test("links a linked listing and the news title that the review names", async () => {
    const api = site(
      {
        listingLinks: [listingLink("456", 6)],
        listings: [{ ...listingRow, group_ids: [], id: 6 }],
      },
      createRoutes(),
    );
    await imported(api.transport, [
      {
        ...reviewData(1),
        listing_id: 456,
        listing_title: "Winter News",
        text: "Lovely gift",
      },
    ]);
    expect(callBody(api.calls, `POST ${reviewBase}`)).toMatchObject({
      items: [
        { item_id: 6, item_type: "listing" },
        { item_id: 3, item_type: "news" },
      ],
    });
    expect(
      callPaths(api.calls).filter((path) => path === `POST ${sourceBase}`),
    ).toHaveLength(1);
  });
});
