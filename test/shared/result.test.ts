import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  errorResult,
  okResult,
  parseOptionalResult,
  requireSuccess,
} from "#shared/result.ts";

describe("result helpers", () => {
  it("creates success and error result shapes", () => {
    expect(okResult(42)).toEqual({ ok: true, value: 42 });
    expect(errorResult("Nope")).toEqual({ error: "Nope", ok: false });
  });

  it("returns undefined without parsing an absent optional value", () => {
    let parsed = false;
    expect(
      parseOptionalResult(undefined, () => {
        parsed = true;
        return okResult(1);
      }),
    ).toEqual(okResult(undefined));
    expect(parsed).toBe(false);
  });

  it("parses a present optional value", () => {
    expect(
      parseOptionalResult("12", (value) => okResult(Number(value))),
    ).toEqual(okResult(12));
  });

  it("accepts a successful result", () => {
    expect(requireSuccess(okResult(42))).toBe(42);
  });

  it("throws the boundary error from a failed result", () => {
    expect(() =>
      requireSuccess({ error: "Invalid setting", ok: false }),
    ).toThrow("Invalid setting");
  });

  it("throws typed error codes with context", () => {
    expect(() =>
      requireSuccess(
        errorResult([{ code: "empty_reference" }, { code: "self_transfer" }]),
        "Post transfer",
      ),
    ).toThrow("Post transfer: empty_reference, self_transfer");
  });

  it("throws one typed error code", () => {
    expect(() =>
      requireSuccess(errorResult([{ code: "empty_reference" }])),
    ).toThrow("empty_reference");
  });

  it("does not replace an explicit empty message with a code", () => {
    expect(() =>
      requireSuccess(errorResult({ code: "fallback", message: "" })),
    ).toThrow("Failed result is missing an error");
  });

  it("rejects an empty error message", () => {
    expect(() => requireSuccess(errorResult(""))).toThrow(
      "Failed result is missing an error",
    );
  });

  it("uses an Error name when its message is empty", () => {
    expect(() => requireSuccess(errorResult(new TypeError()))).toThrow(
      "TypeError",
    );
  });

  it("rejects an error list containing a malformed entry", () => {
    expect(() =>
      requireSuccess(errorResult([{ code: "valid" }, null])),
    ).toThrow("Failed result is missing an error");
  });

  it("rejects a malformed failed result with a useful message", () => {
    expect(() => requireSuccess(JSON.parse('{"ok":false}'))).toThrow(
      "Failed result is missing an error",
    );
  });
});
