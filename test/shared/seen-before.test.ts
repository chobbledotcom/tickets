import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { firstDuplicateOrNull, seenBefore } from "#shared/seen-before.ts";

describe("seenBefore", () => {
  it("returns false for a first key and true for every repeat of it", () => {
    const isRepeat = seenBefore();

    expect(isRepeat("a")).toBe(false);
    expect(isRepeat("b")).toBe(false);
    expect(isRepeat("a")).toBe(true);
    expect(isRepeat("a")).toBe(true);
  });

  it("each tracker starts fresh — one tracker's keys never leak into another", () => {
    const first = seenBefore();
    first("a");

    expect(seenBefore()("a")).toBe(false);
  });

  it("finds the first duplicate item along with its earlier match and index", () => {
    const unique = [
      { id: 1, tag: "a" },
      { id: 2, tag: "b" },
    ];
    expect(firstDuplicateOrNull(unique, (item) => item.tag)).toBeNull();

    const repeated = [
      { id: 1, tag: "a" },
      { id: 2, tag: "b" },
      { id: 3, tag: "a" },
    ];
    expect(firstDuplicateOrNull(repeated, (item) => item.tag)).toEqual({
      first: { id: 1, tag: "a" },
      index: 2,
      item: { id: 3, tag: "a" },
    });
  });
});
