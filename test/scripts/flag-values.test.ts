import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  requireFlagValues,
  splitFlagValues,
  validateFlagValue,
} from "#scripts/flag-values.ts";

describe("splitFlagValues", () => {
  it("keeps every argument that is not the flag, in order", () => {
    expect(splitFlagValues(["a", "--other", "b"], "--flag")).toEqual({
      rest: ["a", "--other", "b"],
      values: [],
    });
  });

  it("collects each value of a repeated flag", () => {
    expect(
      splitFlagValues(["--flag", "one", "mid", "--flag", "two"], "--flag"),
    ).toEqual({ rest: ["mid"], values: ["one", "two"] });
  });

  it("yields undefined for a flag with nothing after it", () => {
    expect(splitFlagValues(["a", "--flag"], "--flag")).toEqual({
      rest: ["a"],
      values: [undefined],
    });
  });
});

describe("validateFlagValue", () => {
  it("returns a non-flag value unchanged", () => {
    expect(validateFlagValue("alpha", "missing")).toBe("alpha");
  });

  it("rejects missing, empty, or flag-like values", () => {
    expect(() => validateFlagValue(undefined, "missing")).toThrow("missing");
    expect(() => validateFlagValue("", "missing")).toThrow("missing");
    expect(() => validateFlagValue("--other", "missing")).toThrow("missing");
  });
});

describe("requireFlagValues", () => {
  it("returns validated values and remaining arguments", () => {
    expect(
      requireFlagValues(
        ["--flag", "one", "mid", "--flag", "two"],
        "--flag",
        "bad",
      ),
    ).toEqual({ rest: ["mid"], values: ["one", "two"] });
  });

  it("throws when any flag occurrence lacks a valid value", () => {
    expect(() =>
      requireFlagValues(["--flag", "--other"], "--flag", "flag needs value"),
    ).toThrow("flag needs value");
    expect(() =>
      requireFlagValues(["--flag"], "--flag", "flag needs value"),
    ).toThrow("flag needs value");
  });
});
