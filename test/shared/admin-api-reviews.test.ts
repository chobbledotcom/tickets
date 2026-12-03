import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  createReviewInput,
  updateReviewInput,
} from "#shared/admin-api-reviews.ts";
import type { Review } from "#shared/reviews/types.ts";

const listing = { id: 2, kind: "listing" as const };
const existing: Review = {
  date: "2026-11-01",
  id: 1,
  name: "Ada",
  rating: 5,
  text: "Lovely",
  url: null,
  urlIndex: null,
};

describe("review API input", () => {
  test("builds a create input with links", () => {
    const input = createReviewInput(
      {
        date: "2026-11-02",
        name: "Grace",
        text: "Very good",
      },
      [listing],
    );
    expect(input).toEqual({
      ok: true,
      value: {
        date: "2026-11-02",
        items: [listing],
        name: "Grace",
        rating: null,
        text: "Very good",
        url: null,
      },
    });
  });

  test("keeps stored fields and links when omitted", () => {
    const input = updateReviewInput({ name: "Grace" }, existing, null);
    expect(input).toEqual({
      ok: true,
      value: {
        date: "2026-11-01",
        items: null,
        name: "Grace",
        rating: 5,
        text: "Lovely",
        url: null,
      },
    });
  });

  test("clears links without changing omitted fields for empty items", () => {
    const input = updateReviewInput({ items: [] }, existing, []);
    expect(input).toEqual({
      ok: true,
      value: {
        date: "2026-11-01",
        items: [],
        name: "Ada",
        rating: 5,
        text: "Lovely",
        url: null,
      },
    });
  });

  test("takes every field a full update supplies", () => {
    const input = updateReviewInput(
      {
        date: "2026-11-03",
        items: [{ item_id: listing.id, item_type: "listing" }],
        name: "Grace",
        rating: 4,
        text: "Better",
        url: "https://example.com/grace",
      },
      existing,
      [listing],
    );
    expect(input).toEqual({
      ok: true,
      value: {
        date: "2026-11-03",
        items: [listing],
        name: "Grace",
        rating: 4,
        text: "Better",
        url: "https://example.com/grace",
      },
    });
  });
});
