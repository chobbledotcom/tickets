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

  test("keeps stored fields an update leaves out", () => {
    const input = updateReviewInput({ name: "Grace" }, existing, [listing]);
    expect(input).toEqual({
      ok: true,
      value: {
        date: "2026-11-01",
        items: [listing],
        name: "Grace",
        rating: 5,
        text: "Lovely",
        url: null,
      },
    });
  });
});
