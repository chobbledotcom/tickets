import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  andThen,
  errorResult,
  okResult,
  refuse,
  requireSuccess,
} from "#shared/result.ts";

describe("result helpers", () => {
  it("creates success and error result shapes", () => {
    expect(okResult(42)).toEqual({ ok: true, value: 42 });
    expect(errorResult("Nope")).toEqual({ error: "Nope", ok: false });
    expect(refuse("notFound")).toEqual({ error: "notFound", ok: false });
  });

  it("maps a successful result with andThen and preserves a refusal", () => {
    expect(andThen(okResult(2), (value) => value * 3)).toEqual({
      ok: true,
      value: 6,
    });
    expect(andThen(refuse("nope"), (value: number) => value * 3)).toEqual({
      error: "nope",
      ok: false,
    });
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
