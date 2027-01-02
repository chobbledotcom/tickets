import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  isPublicListing,
  isStandaloneBookable,
} from "#shared/listings/visibility.ts";

describe("listing visibility", () => {
  const cases = [
    { active: true, expected: true, hidden: false },
    { active: false, expected: false, hidden: false },
    { active: true, expected: false, hidden: true },
  ];

  for (const { active, expected, hidden } of cases) {
    it(`active ${active}, hidden ${hidden} is ${expected}`, () => {
      expect(isPublicListing({ active, hidden })).toBe(expected);
    });
  }

  it("excludes non-standalone children and sold-out parents from standalone booking", () => {
    const bookable = isStandaloneBookable(new Set([2]), new Set([3]));
    expect(bookable({ id: 1 })).toBe(true);
    expect(bookable({ id: 2 })).toBe(false);
    expect(bookable({ id: 3 })).toBe(false);
  });
});
