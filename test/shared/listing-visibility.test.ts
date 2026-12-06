import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { isPublicListing } from "#shared/listing-visibility.ts";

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
});
