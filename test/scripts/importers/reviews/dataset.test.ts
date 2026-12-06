import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { externalClaims } from "#scripts/importers/reviews/dataset.ts";
import { reviewLink } from "./etsy-support.ts";

describe("review dataset", () => {
  test("maps every named link and skips an unnamed link", () => {
    const named = reviewLink("one", 10);
    const unnamed = { ...reviewLink("two", 11), external_id: null };
    expect(externalClaims([named, unnamed])).toEqual([
      {
        external_id: "one",
        id: named.id,
        link_id: 10,
        link_type: "review",
      },
    ]);
  });
});
