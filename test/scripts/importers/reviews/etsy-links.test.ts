import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { legacyCandidates } from "#scripts/importers/reviews/etsy-links.ts";
import type { AdminApiExternalSourceLink } from "#shared/admin-api-external-sources.ts";
import { reviewLink } from "./etsy-support.ts";

const reviewUrl = (reviewId: string) =>
  `https://www.etsy.com/shop/SomeShop/reviews#review-${reviewId}`;

describe("legacy Etsy review candidates", () => {
  test("keeps only saved reviews that have no source link", () => {
    const links: AdminApiExternalSourceLink[] = [
      reviewLink("1", 1),
      reviewLink("other", 2),
      { ...reviewLink("listing", 3), link_type: "listing" },
      { ...reviewLink("unnamed", 4), external_id: null },
    ];
    expect(
      legacyCandidates(
        [
          { id: 1, url: reviewUrl("1") },
          { id: 2, url: reviewUrl("2") },
          { id: 3, url: reviewUrl("3") },
          { id: 4, url: reviewUrl("4") },
          { id: 5, url: null },
          { id: 6, url: "https://example.com/review-6" },
          { id: 7, url: reviewUrl("7") },
        ],
        links,
      ),
    ).toEqual([
      { externalId: "3", reviewId: 3 },
      { externalId: "7", reviewId: 7 },
    ]);
  });

  test("refuses two saved reviews that name the same Etsy review", () => {
    expect(() =>
      legacyCandidates(
        [
          { id: 8, url: reviewUrl("8") },
          { id: 9, url: reviewUrl("8") },
        ],
        [],
      ),
    ).toThrow("More than one review uses Etsy review 8. Keep one.");
  });
});
