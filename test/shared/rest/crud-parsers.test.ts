/** Direct unit tests for the admin record parsing helpers. The record API
 *  integration tests exercise the full request path; these test the parsing
 *  helpers directly so mutation testing has a mirror for crud-parsers.ts. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { ADMIN_API } from "#routes/auth.ts";
import { dateField, textField } from "#shared/rest/api-body-fields.ts";
import {
  answerParsed,
  optionalDateString,
  parseApiBody,
  parseArray,
  parseOptionalArray,
  parseUpdateSlug,
  requireDateString,
  requireStrings,
  requireTextField,
  withApiEntity,
  writeRequiredText,
} from "#shared/rest/crud-parsers.ts";
import { errorResult, okResult } from "#shared/result.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestApiKeyToken, requestAsApiKey } from "#test-utils/session.ts";

it("requireStrings trims and extracts the named keys", () => {
  expect(requireStrings({ name: " mutated " }, ["name"])).toEqual({
    ok: true,
    value: { name: "mutated" },
  });
});

it("requireStrings names the first missing key", () => {
  expect(requireStrings({}, ["name", "start_date"])).toEqual({
    error: "name is required",
    ok: false,
  });
});

it("requireDateString trims and validates a real calendar day", () => {
  expect(
    requireDateString({ start_date: " 2027-06-01 " }, "start_date"),
  ).toEqual({ ok: true, value: "2027-06-01" });
  expect(requireDateString({ start_date: "2027-6-1" }, "start_date")).toEqual({
    error: "start_date has an invalid value",
    ok: false,
  });
  expect(requireDateString({ start_date: 42 }, "start_date")).toEqual({
    error: "start_date has an invalid value",
    ok: false,
  });
  expect(requireDateString({}, "start_date")).toEqual({
    error: "start_date is required",
    ok: false,
  });
});

it("requireDateString answers a blank text as required, not invalid", () => {
  expect(requireDateString({ start_date: "" }, "start_date")).toEqual({
    error: "start_date is required",
    ok: false,
  });
  expect(requireDateString({ start_date: "   " }, "start_date")).toEqual({
    error: "start_date is required",
    ok: false,
  });
});

it("optionalDateString keeps the fallback when the key is absent", () => {
  expect(optionalDateString({}, "start_date", "2026-01-01")).toEqual({
    ok: true,
    value: "2026-01-01",
  });
  expect(
    optionalDateString({ start_date: 42 }, "start_date", "2026-01-01"),
  ).toEqual({ error: "start_date has an invalid value", ok: false });
  expect(
    optionalDateString({ start_date: " 2027-06-01 " }, "start_date", "x"),
  ).toEqual({ ok: true, value: "2027-06-01" });
});

it("optionalDateString cleans a stored fallback date", () => {
  expect(optionalDateString({}, "start_date", " 2027-06-01 ")).toEqual({
    ok: true,
    value: "2027-06-01",
  });
});

it("optionalDateString stops loudly on an unusable stored fallback", () => {
  expect(() => optionalDateString({}, "start_date", "2027-6-1")).toThrow(
    "fallback does not hold a usable date: 2027-6-1",
  );
  expect(() => optionalDateString({}, "start_date", "not-a-date")).toThrow(
    "fallback does not hold a usable date: not-a-date",
  );
});

it("parseOptionalArray maps each entry through the parser", () => {
  expect(
    parseOptionalArray([1, 2], "items", (item) => okResult(Number(item))),
  ).toEqual({ ok: true, value: [1, 2] });
});

it("parseOptionalArray names a refused entry's index", () => {
  expect(
    parseOptionalArray([1, "two"], "items", (item, index) =>
      typeof item === "number"
        ? okResult(item)
        : { error: `items[${index}] must be a number`, ok: false },
    ),
  ).toEqual({ error: "items[1] must be a number", ok: false });
});

it("parseArray refuses an absent or non-array value", () => {
  const parse = (raw: unknown) =>
    parseArray("lines", (item) => okResult(item))(raw);
  expect(parse(undefined)).toEqual({
    error: "lines must be an array",
    ok: false,
  });
  expect(parse("a")).toEqual({ error: "lines must be an array", ok: false });
  expect(parse([1])).toEqual({ ok: true, value: [1] });
});

it("parseOptionalArray leaves an absent value alone and refuses a non-array", () => {
  const parse = (raw: unknown) =>
    parseOptionalArray(raw, "items", (item) => okResult(item));
  expect(parse(undefined)).toEqual({ ok: true, value: undefined });
  expect(parse({})).toEqual({ error: "items must be an array", ok: false });
});

/** One body schema, so every parseApiBody case reads one shape. */
const NAME_BODY_SCHEMA = v.object({
  alt_text: v.optional(v.string()),
  name: textField("name").create,
});

it("parseApiBody answers the schema's own message for a wrong type", () => {
  expect(parseApiBody(NAME_BODY_SCHEMA, { name: 7 })).toEqual({
    error: "name must be a string",
    ok: false,
  });
  // Valibot names a missing object key itself. parseApiBody fills every
  // declared key in first, so the field's schema answers instead.
  expect(parseApiBody(NAME_BODY_SCHEMA, {})).toEqual({
    error: "name is required",
    ok: false,
  });
});

it("parseApiBody returns the parsed body", () => {
  expect(parseApiBody(NAME_BODY_SCHEMA, { name: "Poster" })).toEqual({
    ok: true,
    value: { name: "Poster" },
  });
});

it("answerParsed runs the handler for ok input and answers 400 for a refusal", async () => {
  const accepted = await answerParsed(okResult({ name: "free" }), (input) =>
    Promise.resolve(Response.json(input)),
  );
  expect(accepted.status).toBe(200);
  expect(await accepted.json()).toEqual({ name: "free" });

  const refused = await answerParsed(errorResult("That name is taken"), () =>
    Promise.resolve(new Response("must not run")),
  );
  expect(refused.status).toBe(400);
  expect(await refused.json()).toEqual({ error: "That name is taken" });
});

it("parseUpdateSlug trims and lowercases the slug, deriving its index", async () => {
  expect(
    await parseUpdateSlug(
      { slug: " New Slug " },
      "old-slug",
      (slug) => slug.trim().toLowerCase().replaceAll(" ", "-"),
      (slug) => Promise.resolve(`index:${slug}`),
    ),
  ).toEqual({ slug: "new-slug", slugIndex: "index:new-slug" });
});

it("parseUpdateSlug keeps the existing slug when none is submitted", async () => {
  expect(
    await parseUpdateSlug(
      {},
      "old-slug",
      (slug) => slug,
      (slug) => Promise.resolve(`index:${slug}`),
    ),
  ).toEqual({ slug: "old-slug", slugIndex: "index:old-slug" });
});

it("requireTextField trims the submitted value and refuses missing or non-string values", () => {
  expect(requireTextField({ name: " Updated " }, "name")).toEqual({
    ok: true,
    value: "Updated",
  });
  expect(requireTextField({ name: 123 }, "name")).toEqual({
    error: "name must be a string",
    ok: false,
  });
  expect(requireTextField({ name: null }, "name")).toEqual({
    error: "name must be a string",
    ok: false,
  });
  expect(requireTextField({}, "text")).toEqual({
    error: "text is required",
    ok: false,
  });
  expect(requireTextField({ text: "   " }, "text")).toEqual({
    error: "text is required",
    ok: false,
  });
});

describeWithEnv("withApiEntity", { db: true }, () => {
  it("returns 404 when the lookup finds no row", async () => {
    const apiKey = await createTestApiKeyToken();
    const response = await withApiEntity(
      requestAsApiKey("/api/admin/widgets/999", apiKey),
      () => Promise.resolve(null),
      999,
      "Widget",
      () => Promise.resolve(new Response("should not be called")),
      ADMIN_API,
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Widget not found" });
  });

  it("calls the handler when the row is found", async () => {
    const apiKey = await createTestApiKeyToken();
    const row = { id: 7, name: "Found" };
    const response = await withApiEntity(
      requestAsApiKey("/api/admin/widgets/7", apiKey),
      () => Promise.resolve(row),
      7,
      "Widget",
      (found) => Promise.resolve(Response.json({ widget: found })),
      ADMIN_API,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ widget: row });
  });
});

it("parseApiBody passes a schema that has no object entries", () => {
  expect(parseApiBody(v.unknown(), { name: "Poster" })).toEqual({
    ok: true,
    value: { name: "Poster" },
  });
});

it("dateField names a missing date", () => {
  const schema = v.object({ start_date: dateField("start_date").create });
  expect(parseApiBody(schema, {})).toEqual({
    error: "start_date is required",
    ok: false,
  });
});

it("writeRequiredText reads the supplied or stored text", () => {
  expect(writeRequiredText("name", " New ", "Stored")).toEqual({
    ok: true,
    value: "New",
  });
  expect(writeRequiredText("name", undefined, "Stored")).toEqual({
    ok: true,
    value: "Stored",
  });
  expect(writeRequiredText("name", "  ", "Stored")).toEqual({
    error: "name cannot be empty",
    ok: false,
  });
  expect(writeRequiredText("name", undefined, null)).toEqual({
    error: "name cannot be empty",
    ok: false,
  });
});
