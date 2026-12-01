import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { createReviewSiteGateway } from "#scripts/etsy-import/review-site.ts";

const review = {
  date: "2026-11-01",
  id: 7,
  items: [],
  name: "Ada",
  rating: 5,
  text: "Lovely",
  url: "https://example.com/ada",
};

describe("Etsy review site gateway", () => {
  test("reads reviews, groups, and link options", async () => {
    const calls: string[] = [];
    const gateway = createReviewSiteGateway((request) => {
      calls.push(`${request.method} ${request.path}`); // single-assignment-ignore: The fake records each call once.
      return Promise.resolve({
        data: request.path.startsWith("/api/admin/reviews")
          ? { reviews: [review] }
          : request.path.startsWith("/api/admin/listings")
            ? {
                listings: [{ group_ids: [3], id: 9, name: "Box", slug: "box" }],
              }
            : {
                "item-links": [
                  { active: true, id: 9, label: "Box", type: "listing" },
                ],
              },
      });
    });
    expect(await gateway.listReviews()).toEqual([
      { id: 7, url: "https://example.com/ada" },
    ]);
    expect((await gateway.listingGroups()).get(9)).toEqual([3]);
    expect(await gateway.linkOptions()).toEqual([
      { active: true, id: 9, label: "Box", type: "listing" },
    ]);
    expect(calls).toEqual([
      "GET /api/admin/reviews",
      "GET /api/admin/listings",
      "GET /api/admin/item-links",
    ]);
  });

  test("creates one review", async () => {
    let sent: unknown; // single-assignment-ignore: The fake captures the one request.
    const gateway = createReviewSiteGateway((request) => {
      sent = request.body;
      return Promise.resolve({ data: { review }, status: 201 });
    });
    expect(
      await gateway.createReview({
        date: "2026-11-01",
        items: [],
        name: "Ada",
        rating: 5,
        text: "Lovely",
        url: "https://example.com/ada",
      }),
    ).toBe(7);
    expect(sent).toEqual({
      date: "2026-11-01",
      items: [],
      name: "Ada",
      rating: 5,
      text: "Lovely",
      url: "https://example.com/ada",
    });
  });

  test("refuses a malformed review answer", async () => {
    const gateway = createReviewSiteGateway(() =>
      Promise.resolve({ data: { reviews: [{}] } }),
    );
    await expect(gateway.listReviews()).rejects.toThrow(
      /response failed validation/,
    );
  });

  test("refuses a listing answer without group ids", async () => {
    const gateway = createReviewSiteGateway(() =>
      Promise.resolve({
        data: { listings: [{ id: 1, name: "Box", slug: "box" }] },
      }),
    );
    await expect(gateway.listingGroups()).rejects.toThrow(
      /listing group answer/,
    );
  });
});
