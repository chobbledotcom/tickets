import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { range } from "#fp";

describe("range", () => {
  it("counts up from start, stopping before end", () => {
    expect(range(0, 3)).toEqual([0, 1, 2]);
    expect(range(1, 5)).toEqual([1, 2, 3, 4]);
  });

  it("crosses zero without skipping", () => {
    expect(range(-2, 2)).toEqual([-2, -1, 0, 1]);
  });

  it("is empty when end is not past start", () => {
    expect(range(2, 2)).toEqual([]);
    expect(range(3, 1)).toEqual([]);
  });
});
