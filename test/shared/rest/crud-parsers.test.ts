/** Direct unit tests for the admin record parsing helpers and API body codecs.
 *  The record API integration tests exercise the full request path; these test
 *  the parsing helpers directly so mutation testing has a mirror for
 *  crud-parsers.ts and api-body-fields.ts. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import type { AuthPolicy } from "#routes/auth.ts";
import {
  apiBodyPair,
  dateField,
  idListField,
  parseApiBody,
  slugField,
  textField,
  UPDATE_SLUG_FIELD,
} from "#shared/rest/api-body-fields.ts";
import {
  answerParsed,
  parseArray,
  requireStrings,
  withApiEntity,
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
  expect(parseApiBody(NAME_BODY_SCHEMA, {})).toEqual({
    error: "name is required",
    ok: false,
  });
});

it("parseApiBody returns the parsed body and preserves extra keys for strictObject", () => {
  expect(parseApiBody(NAME_BODY_SCHEMA, { name: "Poster" })).toEqual({
    ok: true,
    value: { name: "Poster" },
  });
  const strict = v.strictObject({ name: textField("name").create });
  expect(parseApiBody(strict, { extra: 1, name: "Poster" }).ok).toBe(false);
  expect(parseApiBody(strict, { name: "Poster" })).toEqual({
    ok: true,
    value: { name: "Poster" },
  });
});

it("parseApiBody passes a schema that has no object entries", () => {
  expect(parseApiBody(v.unknown(), { name: "Poster" })).toEqual({
    ok: true,
    value: { name: "Poster" },
  });
});

it("dateField trims, validates real calendar dates, and reports missing vs invalid", () => {
  const pair = apiBodyPair({ start_date: dateField("start_date") });
  expect(parseApiBody(pair.create, {})).toEqual({
    error: "start_date is required",
    ok: false,
  });
  expect(parseApiBody(pair.create, { start_date: "   " })).toEqual({
    error: "start_date is required",
    ok: false,
  });
  expect(parseApiBody(pair.create, { start_date: 42 })).toEqual({
    error: "start_date has an invalid value",
    ok: false,
  });
  expect(parseApiBody(pair.create, { start_date: "2027-02-30" })).toEqual({
    error: "start_date has an invalid value",
    ok: false,
  });
  expect(parseApiBody(pair.create, { start_date: " 2027-06-01 " })).toEqual({
    ok: true,
    value: { start_date: "2027-06-01" },
  });
  expect(parseApiBody(pair.update, {})).toEqual({ ok: true, value: {} });
  expect(parseApiBody(pair.update, { start_date: "" })).toEqual({
    error: "start_date has an invalid value",
    ok: false,
  });
  expect(parseApiBody(pair.update, { start_date: "2027-02-30" })).toEqual({
    error: "start_date has an invalid value",
    ok: false,
  });
  expect(parseApiBody(pair.update, { start_date: " 2027-06-01 " })).toEqual({
    ok: true,
    value: { start_date: "2027-06-01" },
  });
});

it("textField cleans and rejects blank values on both create and update", () => {
  const defaultPair = apiBodyPair({ name: textField("name") });
  expect(parseApiBody(defaultPair.create, { name: "  " })).toEqual({
    error: "name is required",
    ok: false,
  });
  expect(parseApiBody(defaultPair.update, { name: "  " })).toEqual({
    error: "name cannot be empty",
    ok: false,
  });
  expect(parseApiBody(defaultPair.update, { name: " New " })).toEqual({
    ok: true,
    value: { name: "New" },
  });

  const customPair = apiBodyPair({
    name: textField("name", "Image name is required"),
  });
  expect(parseApiBody(customPair.update, { name: "" })).toEqual({
    error: "Image name is required",
    ok: false,
  });
});

it("slugField and UPDATE_SLUG_FIELD normalize and validate slugs", () => {
  const pair = apiBodyPair({ slug: slugField() });
  expect(parseApiBody(pair.create, {})).toEqual({
    error: "Slug is required",
    ok: false,
  });
  expect(parseApiBody(pair.create, { slug: " My Page " })).toEqual({
    ok: true,
    value: { slug: "my-page" },
  });
  expect(parseApiBody(pair.update, { slug: "bad!!slug" })).toEqual({
    error:
      "Slug must be lowercase letters and numbers separated by single hyphens or underscores",
    ok: false,
  });

  const updateOnly = apiBodyPair({}, { updateOnly: UPDATE_SLUG_FIELD });
  expect(parseApiBody(updateOnly.update, { slug: " Drama Club " })).toEqual({
    ok: true,
    value: { slug: "drama-club" },
  });
  expect(parseApiBody(updateOnly.update, { slug: "" })).toEqual({
    error: "Slug is required",
    ok: false,
  });
});

it("apiBodyPair does not double-wrap already-optional update schemas", () => {
  const pair = apiBodyPair({ ids: idListField("ids") });
  const idsEntry = pair.update.entries.ids as v.OptionalSchema<
    v.GenericSchema,
    undefined
  >;
  expect(idsEntry.type).toBe("optional");
  expect(idsEntry.wrapped.type).toBe("array");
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

const STAFF_API: AuthPolicy<"json"> = { allowApiKey: true, body: "json" };

describeWithEnv("withApiEntity", { db: true }, () => {
  it("returns 404 when the lookup finds no row", async () => {
    const apiKey = await createTestApiKeyToken();
    const response = await withApiEntity(
      requestAsApiKey("/api/admin/widgets/999", apiKey),
      () => Promise.resolve(null),
      999,
      "Widget",
      () => Promise.resolve(new Response("should not be called")),
      STAFF_API,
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
      STAFF_API,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ widget: row });
  });
});
