import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  chooseListing,
  cleanListingName,
  diceScore,
  jaccardScore,
  scoreListing,
} from "#scripts/importers/etsy/match.ts";

const listings = [
  { id: 1, name: "Organic Face Cream" },
  { id: 2, name: "Rosy Glow Facial Oil" },
];

/* jscpd:ignore-start -- static data, not code */
const FUZZY_TIE = [
  { id: 1, name: "Organic Face Cream A" },
  { id: 2, name: "Organic Face Cream B" },
];
/* jscpd:ignore-end */

const choose = (overrides: Record<string, unknown> = {}) =>
  chooseListing({
    fuzzy: true,
    linkedId: null,
    listings,
    manualId: null,
    minScore: 0.7,
    title: "Organic Face Cream | Handmade",
    ...overrides,
  } as Parameters<typeof chooseListing>[0]);

describe("Etsy listing matching", () => {
  test("cleans a title to its product segment", () => {
    expect(
      [
        "Organic Face Cream | Handmade | Vegan",
        "Spa Gift Box | Rosy Christmas",
        "",
      ].map(cleanListingName),
    ).toEqual(["Organic Face Cream", "Rosy Christmas Spa Gift Box", ""]);
  });

  test("keeps an all-filler title and scores empty text", () => {
    expect(cleanListingName("Spa Gift Box")).toBe("Spa Gift Box");
    expect(diceScore("", "")).toBe(1);
    expect(jaccardScore("", "")).toBe(1);
  });

  test("refuses a fuzzy tie", () => {
    const choice = choose({
      listings: FUZZY_TIE,
      minScore: 0.1,
      title: "Organic Face Cream",
    });
    expect(choice).toMatchObject({ kind: "ambiguous" });
  });

  test("matches one exact folded name", () => {
    expect(choose()).toEqual({
      kind: "exact",
      listing: { id: 1, name: "Organic Face Cream" },
    });
  });

  test("refuses two exact names", () => {
    expect(
      choose({
        listings: [
          { id: 1, name: "Organic Face Cream" },
          { id: 2, name: "organic face cream" },
        ],
      }),
    ).toEqual({
      candidates: [
        { id: 1, name: "Organic Face Cream" },
        { id: 2, name: "organic face cream" },
      ],
      kind: "ambiguous",
    });
  });

  test("uses the Etsy link before a name", () => {
    expect(choose({ linkedId: 2 })).toMatchObject({
      kind: "linked",
      listing: { id: 2 },
    });
    expect(choose({ linkedId: 99 })).toEqual({
      kind: "broken-link",
      linkId: 99,
    });
  });

  test("finds one clear fuzzy match", () => {
    const choice = choose({
      listings: [{ id: 1, name: "Organic Face Cream" }],
      title: "Organic Face Cream Deluxe | Handmade",
    });
    expect(choice.kind).toBe("fuzzy");
    if (choice.kind === "fuzzy") {
      expect(choice.listing.id).toBe(1);
      expect(choice.score).toBeGreaterThan(0.7);
    }
  });

  test("creates when fuzzy matching is off or the score is too low", () => {
    const title = "Organic Face Cream Deluxe | Handmade";
    expect(choose({ fuzzy: false, title })).toEqual({ kind: "create" });
    expect(choose({ minScore: 1.01, title })).toEqual({ kind: "create" });
  });

  test("refuses a row without a title", () => {
    expect(choose({ title: " " })).toEqual({ kind: "no-title" });
  });

  test("scores exact and partial names", () => {
    expect(diceScore("Organic Face Cream", "Organic Face Cream")).toBe(1);
    expect(jaccardScore("Rosy Glow", "Rosy Glow Oil")).toBeCloseTo(2 / 3);
    expect(scoreListing("Organic Face Cream", "Organic Face Cream")).toBe(1);
  });
});
