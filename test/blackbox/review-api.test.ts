import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import * as v from "valibot";
import { ItemLinksAnswerSchema } from "#shared/admin-api-item-links.ts";
import { ReviewRowSchema } from "#shared/admin-api-reviews.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { createApp, inProcess } from "./driver.ts";
import { openApi } from "./seed.ts";

const reviewBody = (listingId: number) => ({
  date: "2026-11-01",
  items: [{ item_id: listingId, item_type: "listing" }],
  name: "Ada",
  rating: 5,
  text: "Lovely winter box.",
  url: "https://example.com/reviews/ada",
});

const apiFor = async () => {
  const app = createApp(inProcess);
  await app.logIn();
  return openApi(app);
};

const setupListing = async (name: string) => ({
  api: await apiFor(),
  listing: await createTestListing({ name }),
});

const reviewFrom = (body: unknown) =>
  v.parse(v.object({ review: ReviewRowSchema }), body).review;

describeWithEnv("review admin API", { db: true }, () => {
  test("lists no reviews on a site with none", async () => {
    const api = await apiFor();
    const listed = await api.get("/api/admin/reviews");
    expect(listed.status).toBe(200);
    expect(listed.body).toEqual({ reviews: [] });
  });

  test("creates a review with item links and lists it", async () => {
    const { api, listing } = await setupListing("Winter box");

    const created = await api.post(
      "/api/admin/reviews",
      reviewBody(listing.id),
    );
    expect(created.status).toBe(201);
    const review = reviewFrom(created.body);
    expect(review).toMatchObject({
      date: "2026-11-01",
      items: [{ item_id: listing.id, item_type: "listing" }],
      name: "Ada",
      rating: 5,
      text: "Lovely winter box.",
      url: "https://example.com/reviews/ada",
    });

    const listed = await api.get("/api/admin/reviews");
    expect(listed.status).toBe(200);
    expect(
      v.parse(v.object({ reviews: v.array(ReviewRowSchema) }), listed.body)
        .reviews,
    ).toEqual([review]);

    const reviewPath = `/api/admin/reviews/${review.id}`;
    const updated = await api.put(reviewPath, {
      name: "Ada B",
    });
    expect(updated.status).toBe(200);
    expect(reviewFrom(updated.body)).toMatchObject({
      items: [{ item_id: listing.id, item_type: "listing" }],
      name: "Ada B",
      text: "Lovely winter box.",
    });

    const refused = await api.put(reviewPath, {
      items: [{ item_id: listing.id + 1, item_type: "listing" }],
      name: "Must not be saved",
    });
    expect(refused.status).toBe(400);

    const kept = await api.get(reviewPath);
    expect(kept.status).toBe(200);
    expect(reviewFrom(kept.body)).toMatchObject({
      items: review.items,
      name: "Ada B",
    });

    const cleared = await api.put(reviewPath, {
      items: [],
      rating: 4,
      url: "https://example.com/reviews/ada-b",
    });
    expect(cleared.status).toBe(200);
    expect(reviewFrom(cleared.body)).toMatchObject({
      items: [],
      name: "Ada B",
      rating: 4,
      url: "https://example.com/reviews/ada-b",
    });
    const persisted = await api.get(reviewPath);
    expect(persisted.status).toBe(200);
    expect(reviewFrom(persisted.body).items).toEqual([]);
  });

  test("accepts omitted optional review fields", async () => {
    const api = await apiFor();

    const created = await api.post("/api/admin/reviews", {
      date: "2026-11-02",
      name: "Grace",
      text: "No rating, URL, or links.",
    });
    expect(created.status).toBe(201);
    expect(reviewFrom(created.body)).toMatchObject({
      items: [],
      name: "Grace",
      rating: null,
      url: null,
    });
  });

  test("offers the linked records as choices", async () => {
    const { api, listing } = await setupListing("Linked listing");

    const answer = await api.get("/api/admin/item-links");
    expect(answer.status).toBe(200);
    expect(
      v.parse(ItemLinksAnswerSchema, answer.body)["item-links"],
    ).toContainEqual({
      active: true,
      id: listing.id,
      label: "Linked listing",
      type: "listing",
    });
  });
});
