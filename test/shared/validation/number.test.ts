import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  clampInteger,
  parseNonNegativeInt,
  parsePositiveInt,
} from "#shared/validation/number.ts";

/** Asserts each input parses to the value written beside it. */
const expectParsed = (
  parse: (text: string) => number | null,
  cases: readonly (readonly [string, number])[],
): void => {
  for (const [text, expected] of cases) expect(parse(text)).toBe(expected);
};

/** Asserts each input is rejected as null. */
const expectRejected = (
  parse: (text: string) => number | null,
  values: readonly string[],
): void => {
  for (const value of values) expect(parse(value)).toBeNull();
};

describe("clampInteger", () => {
  const clampDays = clampInteger(1, 90);

  it("clamps valid integers outside the range", () => {
    expect(clampDays(-2)).toBe(1);
    expect(clampDays(500)).toBe(90);
  });

  it("leaves valid integers within the range unchanged", () => {
    expect(clampDays(37)).toBe(37);
  });

  it("rejects malformed numbers", () => {
    for (const value of [
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      expect(() => clampDays(value)).toThrow();
    }
  });
});

describe("parseNonNegativeInt", () => {
  it("accepts zero and positive decimal integers, including leading zeros", () => {
    expectParsed(parseNonNegativeInt, [
      ["0", 0],
      ["12", 12],
      ["007", 7],
      [" 12 ", 12],
    ]);
  });

  it("rejects signs, fractions, exponents and trailing junk", () => {
    expectRejected(parseNonNegativeInt, ["", "-1", "+1", "1.5", "1e2", "2x"]);
  });

  it("rejects integers above JavaScript's safe range", () => {
    expect(parseNonNegativeInt(String(Number.MAX_SAFE_INTEGER + 1))).toBeNull();
  });
});

describe("parsePositiveInt", () => {
  it("accepts positive plain decimal integers", () => {
    expectParsed(parsePositiveInt, [
      ["1", 1],
      ["007", 7],
      [" 7 ", 7],
    ]);
  });

  it("rejects zero, signs, fractions, exponents and trailing junk", () => {
    expectRejected(parsePositiveInt, ["0", "-1", "+1", "1.5", "1e2", "1abc"]);
  });
});
