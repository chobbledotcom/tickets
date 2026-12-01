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

    const updated = await api.put(`/api/admin/reviews/${review.id}`, {
      name: "Ada B",
    });
    expect(updated.status).toBe(200);
    expect(reviewFrom(updated.body)).toMatchObject({
      items: [{ item_id: listing.id, item_type: "listing" }],
      name: "Ada B",
      text: "Lovely winter box.",
    });

    const relinked = await api.put(`/api/admin/reviews/${review.id}`, {
      items: [],
      rating: 4,
      url: "https://example.com/reviews/ada-b",
    });
    expect(relinked.status).toBe(200);
    expect(reviewFrom(relinked.body)).toMatchObject({
      items: [],
      name: "Ada B",
      rating: 4,
      url: "https://example.com/reviews/ada-b",
    });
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
