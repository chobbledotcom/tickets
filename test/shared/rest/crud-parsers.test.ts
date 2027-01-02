/** Direct unit tests for the admin record parsing helpers. The record API
 *  integration tests exercise the full request path; these test the parsing
 *  helpers directly so mutation testing has a mirror for crud-parsers.ts. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { ADMIN_API } from "#features/auth/index.ts";
import { paramFault } from "#shared/param-faults.ts";
import {
  apiBodyPair,
  dateField,
  textField,
  UPDATE_SLUG_FIELD,
} from "#shared/rest/api-body-fields.ts";
import {
  answerParsed,
  optionalDateString,
  parseApiBody,
  requireDateString,
  withApiEntity,
  writeRequiredText,
} from "#shared/rest/crud-parsers.ts";
import { errorResult, okResult } from "#shared/result.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestApiKeyToken, requestAsApiKey } from "#test-utils/session.ts";

it("requireDateString trims and validates a real calendar day", () => {
  expect(
    requireDateString({ start_date: " 2027-06-01 " }, "start_date"),
  ).toEqual({ ok: true, value: "2027-06-01" });
  expect(requireDateString({ start_date: "2027-6-1" }, "start_date")).toEqual({
    error: paramFault("date", "start_date", "has an invalid value"),
    ok: false,
  });
  expect(requireDateString({ start_date: 42 }, "start_date")).toEqual({
    error: paramFault("date", "start_date", "has an invalid value"),
    ok: false,
  });
  expect(requireDateString({}, "start_date")).toEqual({
    error: paramFault("required", "start_date", "is required"),
    ok: false,
  });
});

it("requireDateString answers a blank text as required, not invalid", () => {
  expect(requireDateString({ start_date: "" }, "start_date")).toEqual({
    error: paramFault("required", "start_date", "is required"),
    ok: false,
  });
  expect(requireDateString({ start_date: "   " }, "start_date")).toEqual({
    error: paramFault("required", "start_date", "is required"),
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
  ).toEqual({
    error: paramFault("date", "start_date", "has an invalid value"),
    ok: false,
  });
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

it("dateField names a missing date and rejects invalid calendar dates", () => {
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

it("textField cleans and rejects blank values on create and checks type on update", () => {
  const defaultPair = apiBodyPair({ name: textField("name") });
  expect(parseApiBody(defaultPair.create, { name: "  " })).toEqual({
    error: "name is required",
    ok: false,
  });
  expect(parseApiBody(defaultPair.update, { name: "  " })).toEqual({
    ok: true,
    value: { name: "  " },
  });
  expect(parseApiBody(defaultPair.update, { name: 42 })).toEqual({
    error: "name must be a string",
    ok: false,
  });
  expect(parseApiBody(defaultPair.update, { name: " New " })).toEqual({
    ok: true,
    value: { name: " New " },
  });
});

it("UPDATE_SLUG_FIELD normalizes and validates slugs", () => {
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
    error: paramFault("text", "name", "cannot be empty"),
    ok: false,
  });
  expect(writeRequiredText("name", undefined, null)).toEqual({
    error: paramFault("text", "name", "cannot be empty"),
    ok: false,
  });
  expect(writeRequiredText("name", undefined, "")).toEqual({
    error: paramFault("text", "name", "cannot be empty"),
    ok: false,
  });
});
