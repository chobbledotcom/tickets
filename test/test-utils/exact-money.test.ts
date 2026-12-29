import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { exactShares, roundedRatio } from "#test-utils/exact-money.ts";

describe("exact money reference helpers", () => {
  it("rounds half-units up in roundedRatio", () => {
    expect(roundedRatio(1n, 2n)).toBe(1n);
    expect(roundedRatio(1n, 3n)).toBe(0n);
    expect(roundedRatio(5n, 2n)).toBe(3n);
  });

  it("allocates remainders by remainder, priority, index, and cap", () => {
    expect(exactShares([1, 2], 1)).toEqual([0, 1]);
    expect(exactShares([1, 1, 1], 10)).toEqual([4, 3, 3]);
    expect(exactShares([1, 1], 1, undefined, [2, 1])).toEqual([0, 1]);
    expect(exactShares([1, 1], 3, [1, 3])).toEqual([1, 2]);
  });

  it("rejects non-positive total weight or negative amount", () => {
    expect(() => exactShares([0, 0], 10)).toThrow(RangeError);
    expect(() => exactShares([1, 2], -1)).toThrow(RangeError);
  });
});
