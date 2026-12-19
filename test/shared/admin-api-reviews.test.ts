import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  CreateReviewBodySchema,
  createReviewInput,
  UpdateReviewBodySchema,
  updateReviewInput,
} from "#shared/admin-api-reviews.ts";
import { parseApiBody } from "#shared/rest/api-body-fields.ts";
import { requireSuccess } from "#shared/result.ts";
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
  it("builds a create input with links", () => {
    const body = requireSuccess(
      parseApiBody(CreateReviewBodySchema, {
        date: "2026-11-02",
        name: "Grace",
        text: "Very good",
      }),
    );
    const input = createReviewInput(body, [listing]);
    expect(input).toEqual({
      date: "2026-11-02",
      items: [listing],
      name: "Grace",
      rating: null,
      text: "Very good",
      url: null,
    });
  });

  it("keeps stored fields and links when omitted", () => {
    const input = updateReviewInput(
      requireSuccess(parseApiBody(UpdateReviewBodySchema, { name: "Grace" })),
      existing,
      null,
    );
    expect(input).toEqual({
      date: "2026-11-01",
      items: null,
      name: "Grace",
      rating: 5,
      text: "Lovely",
      url: null,
    });
  });

  it("clears links without changing omitted fields for empty items", () => {
    const input = updateReviewInput(
      requireSuccess(parseApiBody(UpdateReviewBodySchema, { items: [] })),
      existing,
      [],
    );
    expect(input).toEqual({
      date: "2026-11-01",
      items: [],
      name: "Ada",
      rating: 5,
      text: "Lovely",
      url: null,
    });
  });

  it("takes every field a full update supplies", () => {
    const body = requireSuccess(
      parseApiBody(UpdateReviewBodySchema, {
        date: "2026-11-03",
        items: [{ item_id: listing.id, item_type: "listing" }],
        name: "Grace",
        rating: 4,
        text: "Better",
        url: "https://example.com/grace",
      }),
    );
    const input = updateReviewInput(body, existing, [listing]);
    expect(input).toEqual({
      date: "2026-11-03",
      items: [listing],
      name: "Grace",
      rating: 4,
      text: "Better",
      url: "https://example.com/grace",
    });
  });
});
