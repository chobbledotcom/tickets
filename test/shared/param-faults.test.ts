import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import { codedAs, readParam, requiredSingle } from "#shared/param-faults.ts";

describe("readParam", () => {
  const ShortCodeSpec = codedAs("too_long")(
    requiredSingle(
      v.pipe(v.string(), v.maxLength(3)),
      "must be at most 3 chars",
    ),
  );

  it("reports repeated params as repeated without confusing an inner string maxLength", () => {
    expect(
      readParam(new URLSearchParams("code=abc"), "code", ShortCodeSpec),
    ).toEqual({
      ok: true,
      value: "abc",
    });
    expect(
      readParam(new URLSearchParams("code=a&code=b"), "code", ShortCodeSpec),
    ).toEqual({
      error: {
        apiRule: "must appear once",
        code: "repeated",
        param: "code",
      },
      ok: false,
    });
    expect(
      readParam(new URLSearchParams("code=abcd"), "code", ShortCodeSpec),
    ).toEqual({
      error: {
        apiRule: "must be at most 3 chars",
        code: "too_long",
        param: "code",
      },
      ok: false,
    });
  });
});
