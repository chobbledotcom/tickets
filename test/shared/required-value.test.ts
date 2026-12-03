import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { firstOf, requireValue } from "#shared/required-value.ts";

describe("requireValue", () => {
  test("returns a present value", () => {
    expect(requireValue(7, "missing")).toBe(7);
  });

  test("throws the supplied message for a missing value", () => {
    expect(() => requireValue(null, "Expected value is missing")).toThrow(
      "Expected value is missing",
    );
  });

  test("treats undefined as missing", () => {
    expect(() => requireValue(undefined, "Undefined value is missing")).toThrow(
      "Undefined value is missing",
    );
  });

  test("preserves falsy present values", () => {
    expect(
      [0, false, ""].map((value) => requireValue(value, "missing")),
    ).toEqual([0, false, ""]);
  });
});

describe("firstOf", () => {
  test("returns the first item and the rest", () => {
    expect(firstOf(["a", "b"], "empty")).toEqual(["a", "b"]);
  });

  test("throws the supplied message for an empty list", () => {
    expect(() => firstOf([], "Expected a first item")).toThrow(
      "Expected a first item",
    );
  });
});
