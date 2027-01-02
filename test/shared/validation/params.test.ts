import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import { FormParams } from "#shared/forms/data.ts";
import { PositiveIntSchema } from "#shared/validation/number.ts";
import {
  paramOr,
  parseIdList,
  parseParams,
  pickListError,
  pickListIdsParam,
  readSearchParams,
  repeatedParam,
  singleParam,
} from "#shared/validation/params.ts";
import { NonEmptyTextSchema } from "#shared/validation/string.ts";

describe("singleParam and parseParams", () => {
  const schema = v.object({
    count: singleParam(PositiveIntSchema, "Must be a positive whole number"),
    note: singleParam(v.string()),
  });

  it("trims a single occurrence and defaults absent keys to empty string", () => {
    const form = new FormParams("count=%2042%20");
    expect(parseParams(form, schema)).toEqual({
      ok: true,
      value: { count: 42, note: "" },
    });
  });

  it("rejects invalid values with the domain message", () => {
    const form = new FormParams("count=0");
    expect(parseParams(form, schema)).toEqual({
      error: "Must be a positive whole number",
      ok: false,
    });
  });

  it("rejects repeated occurrences instead of flattening", () => {
    const repeatedCount = new FormParams("count=1&count=2");
    expect(parseParams(repeatedCount, schema)).toEqual({
      error: "Must be a positive whole number",
      ok: false,
    });

    const repeatedNote = new FormParams("count=1&note=a&note=b");
    expect(parseParams(repeatedNote, schema).ok).toBe(false);
  });

  it("reports the schema's own error when no domain message is given", () => {
    const rawSchema = v.object({ name: singleParam(NonEmptyTextSchema) });
    expect(parseParams(new FormParams("name=%20%20"), rawSchema).ok).toBe(
      false,
    );
  });
});

describe("repeatedParam", () => {
  const schema = v.object({
    ids: repeatedParam(PositiveIntSchema, "Pick valid ids"),
  });

  it("reads every value, trims, drops blanks, and validates each entry", () => {
    const form = new FormParams();
    form.append("ids", "1");
    form.append("ids", "  ");
    form.append("ids", " 2 ");
    expect(parseParams(form, schema)).toEqual({
      ok: true,
      value: { ids: [1, 2] },
    });
    expect(parseParams(new FormParams(), schema)).toEqual({
      ok: true,
      value: { ids: [] },
    });
  });

  it("refuses any non-matching item instead of dropping it", () => {
    for (const refused of ["0", "-4", "abc", "1.5", "2x"]) {
      const form = new FormParams();
      form.append("ids", "1");
      form.append("ids", refused);
      expect(parseParams(form, schema)).toEqual({
        error: "Pick valid ids",
        ok: false,
      });
    }
  });

  it("works without a custom message", () => {
    const plain = v.object({ ids: repeatedParam(PositiveIntSchema) });
    expect(parseParams(new FormParams("ids=3&ids=4"), plain)).toEqual({
      ok: true,
      value: { ids: [3, 4] },
    });
    expect(parseParams(new FormParams("ids=nope"), plain).ok).toBe(false);
  });

  it("builds standard pick-list id schemas with translated copy", () => {
    const pick = v.object({ ids: pickListIdsParam("terms.groups") });
    expect(parseParams(new FormParams("ids=bad"), pick)).toEqual({
      error: pickListError("terms.groups"),
      ok: false,
    });
  });
});

describe("parseParams on requests, readSearchParams, and paramOr", () => {
  const strictSchema = v.object({
    attendee: singleParam(PositiveIntSchema),
  });
  const tolerantSchema = v.object({
    attendee: paramOr(PositiveIntSchema, null),
    view: paramOr(v.picklist(["all", "open"]), "open"),
  });

  it("parses from both Request and URLSearchParams", () => {
    const request = new Request("https://example.test/admin?attendee=7");
    expect(parseParams(request, strictSchema)).toEqual({
      ok: true,
      value: { attendee: 7 },
    });
    expect(
      parseParams(new URLSearchParams("attendee=9"), strictSchema),
    ).toEqual({
      ok: true,
      value: { attendee: 9 },
    });
    expect(
      parseParams(new URLSearchParams("attendee=1&attendee=2"), strictSchema)
        .ok,
    ).toBe(false);
  });

  it("falls back when a tolerant param is absent, invalid, or repeated", () => {
    expect(
      readSearchParams(
        new Request("https://example.test/?attendee=5&view=all"),
        tolerantSchema,
      ),
    ).toEqual({ attendee: 5, view: "all" });

    expect(readSearchParams(new URLSearchParams(""), tolerantSchema)).toEqual({
      attendee: null,
      view: "open",
    });

    expect(
      readSearchParams(
        new URLSearchParams("attendee=1&attendee=2&view=bad"),
        tolerantSchema,
      ),
    ).toEqual({ attendee: null, view: "open" });
  });

  it("parses a single repeated positive-id parameter via parseIdList", () => {
    expect(
      parseIdList(new FormParams("ids=1&ids=&ids=2"), "ids", "bad"),
    ).toEqual({ ok: true, value: [1, 2] });
    expect(parseIdList(new FormParams("ids=0"), "ids", "bad")).toEqual({
      error: "bad",
      ok: false,
    });
  });
});
