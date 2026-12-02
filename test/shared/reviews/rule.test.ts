import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { reviewRule } from "#shared/reviews/rule.ts";

const input = (overrides: Record<string, unknown> = {}) => ({
  date: "2026-11-24",
  items: [],
  name: "Jane Smith",
  rating: 5,
  text: "A good review.",
  url: "https://x.co/jane",
  ...overrides,
});

describe("the review rule", () => {
  test("accepts and trims a complete review", () => {
    expect(
      reviewRule(input({ name: " Jane ", text: " Good review. " })),
    ).toEqual({
      ok: true,
      value: {
        date: "2026-11-24",
        items: [],
        name: "Jane",
        rating: 5,
        text: "Good review.",
        url: "https://x.co/jane",
      },
    });
  });

  test("accepts a review with no rating and no URL", () => {
    expect(reviewRule(input({ rating: null, url: " " }))).toEqual({
      ok: true,
      value: {
        date: "2026-11-24",
        items: [],
        name: "Jane Smith",
        rating: null,
        text: "A good review.",
        url: null,
      },
    });
    expect(reviewRule(input({ url: null }))).toMatchObject({
      ok: true,
      value: { url: null },
    });
  });

  /* jscpd:ignore-start -- static data, not code */
  const cases: readonly [string, Record<string, unknown>, string][] = [
    ["a blank name", { name: " " }, "nameRequired"],
    ["a low rating", { rating: 0 }, "ratingInvalid"],
    ["a high rating", { rating: 6 }, "ratingInvalid"],
    ["a fractional rating", { rating: 3.5 }, "ratingInvalid"],
    ["a bad date", { date: "2026-02-31" }, "dateInvalid"],
    ["blank text", { text: " " }, "textRequired"],
    ["a non-web URL", { url: "ftp://x.co" }, "urlInvalid"],
    ["a malformed URL", { url: "not a url" }, "urlInvalid"],
  ];
  /* jscpd:ignore-end */

  for (const [name, overrides, error] of cases) {
    test(`refuses ${name}`, () => {
      expect(reviewRule(input(overrides))).toEqual({
        error,
        ok: false,
      });
    });
  }
});
