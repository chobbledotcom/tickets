import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  codedAs,
  paramSpec,
  readApiParams,
  readParam,
  readParams,
  requiredSingle,
} from "#shared/param-faults.ts";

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

  it("readParams validates multiple parameters, preserves multi-value specs, and stops on first fault", () => {
    const TagsSpec = paramSpec(
      v.array(v.pipe(v.string(), v.nonEmpty())),
      "must not be blank",
    );
    const specs = { code: ShortCodeSpec, tag: TagsSpec };

    expect(
      readParams(new URLSearchParams("code=abc&tag=a&tag=b"), specs),
    ).toEqual({
      ok: true,
      value: { code: "abc", tag: ["a", "b"] },
    });
    expect(readParams(new URLSearchParams("code=abcd&tag="), specs)).toEqual({
      error: {
        apiRule: "must be at most 3 chars",
        code: "too_long",
        param: "code",
      },
      ok: false,
    });
    expect(readParams(new URLSearchParams("code=abc&tag="), specs)).toEqual({
      error: {
        apiRule: "must not be blank",
        code: "choice",
        param: "tag",
      },
      ok: false,
    });
    const parseApi = readApiParams(specs);
    expect(parseApi(new URLSearchParams("code=abc&tag=a"))).toEqual({
      ok: true,
      value: { code: "abc", tag: ["a"] },
    });
    expect(parseApi(new URLSearchParams("code=abcd"))).toEqual({
      error: "code must be at most 3 chars",
      ok: false,
    });
  });

  it("formats faults without a subject and formats plain string refusals", async () => {
    const { apiFaultText, paramFault, refusalText } = await import(
      "#shared/param-faults.ts"
    );
    const bare = paramFault("missing", "", "At least one value is required");
    expect(apiFaultText(bare)).toBe("At least one value is required");
    expect(refusalText(bare)).toBe("At least one value is required");
    expect(refusalText("Already worded")).toBe("Already worded");
  });
});
