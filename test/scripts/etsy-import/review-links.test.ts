import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { reviewLinkTargets } from "#scripts/etsy-import/review-links.ts";
import type {
  ItemLinkOption,
  ItemLinkTarget,
} from "#shared/item-links/target.ts";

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
