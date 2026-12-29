/** The one value rule of each field kind, and the API views, refusals, and
 *  transfer schema that derive from it. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import { columnName } from "#shared/column-names.ts";
import type { FieldSpec } from "#shared/rest/field-specs.ts";
import {
  apiFieldsOf,
  apiRefusal,
  fieldValueSchema,
  transferSchema,
} from "#shared/rest/field-values.ts";
import { MAX_DURATION_DAYS } from "#types";

/* jscpd:ignore-start -- a list of strings, not code */
const PLAIN_FIELDS = [
  { key: "startDate", kind: "date" },
  { key: "name", kind: "name" },
  { key: "isPublic", kind: "switch" },
  { key: "note", kind: "text" },
  { key: "date", kind: "datetime" },
  { key: "closesAt", kind: "optionalDatetime" },
  { key: "durationDays", kind: "durationDays" },
  { key: "unitPrice", kind: "price" },
] as const;
/* jscpd:ignore-end */

const FIELDS = [
  ...PLAIN_FIELDS,
  { key: "seats", kind: "count", min: 1 },
] as const;

/** The issue message one schema answers for a value, or the parsed value. */
const viewAnswer = (schema: v.GenericSchema, value: unknown) => {
  const result = v.safeParse(schema, value);
  return result.success
    ? { ok: true, value: result.output }
    : { error: result.issues[0].message, ok: false };
};

const refused = (error: string) => ({ error, ok: false });
const accepted = (value: unknown) => ({ ok: true, value });

/** Omit a key distributively across a union. */
type OmitKey<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

type NamelessSpec = OmitKey<FieldSpec, "key">;

/** True when the value rule of one field of the kind accepts the value. */
const accepts = (field: NamelessSpec, value: unknown): boolean =>
  v.is(fieldValueSchema({ ...field, key: "x" } as FieldSpec), value);

/** One field of a kind, the values its rule must take, and the values it must
 *  refuse. */
type ValueRule = [NamelessSpec, unknown[], unknown[]];

/** Checks each field takes exactly its good values and refuses its bad ones. */
const expectRules = (rules: ValueRule[]): void => {
  const answers = rules.map(([field, good, bad]) => [
    field,
    good.map((value) => accepts(field, value)),
    bad.map((value) => accepts(field, value)),
  ]);
  expect(answers).toEqual(
    rules.map(([field, good, bad]) => [
      field,
      good.map(() => true),
      bad.map(() => false),
    ]),
  );
};

describe("field values", () => {
  it("apiFieldsOf gives each field the wire views of its own kind", () => {
    const views = apiFieldsOf(FIELDS);
    const cases: [v.GenericSchema, unknown, object][] = [
      [views.start_date.create, 5, refused("start_date has an invalid value")],
      [views.start_date.create, undefined, refused("start_date is required")],
      [views.name.create, " Summer ", accepted("Summer")],
      [views.name.create, 5, refused("name must be a string")],
      [views.is_public.create, undefined, accepted(undefined)],
      [views.is_public.update, "yes", refused("is_public must be a boolean")],
      [views.note.create, undefined, accepted(undefined)],
      [views.note.update, 1, refused("note must be a string")],
      [views.seats.create, undefined, accepted(undefined)],
      [views.seats.update, 2, accepted(2)],
    ];
    expect(Object.keys(views)).toEqual(
      FIELDS.map((field) => columnName(field.key)),
    );
    expect(cases.map(([schema, value]) => viewAnswer(schema, value))).toEqual(
      cases.map(([, , answer]) => answer),
    );
    expect(v.is(views.seats.update, 0)).toBe(false);
  });

  it("a count takes whole numbers from its own minimum", () => {
    expectRules([
      [{ kind: "count", min: 0 }, [0], [-1, Number.MAX_SAFE_INTEGER + 1]],
      [{ kind: "count", min: 1 }, [], [0, 1.5]],
      [{ kind: "count" }, [0], []],
    ]);
  });

  it("a question display type takes only the display types", () => {
    expectRules([
      [
        { kind: "questionDisplayType" },
        ["radio", "select", "free_text"],
        ["checkbox", ""],
      ],
    ]);
  });

  it("each listing kind takes only the values its column holds", () => {
    expectRules([
      [{ kind: "price" }, [0], [-1]],
      [{ kind: "weekdays" }, [["Monday"]], [["monday"]]],
      [{ kind: "listingType" }, ["daily"], ["weekly"]],
      [{ kind: "contactFields" }, ["email,phone"], ["email,fax"]],
      [
        { kind: "durationDays" },
        [1, MAX_DURATION_DAYS],
        [0, MAX_DURATION_DAYS + 1],
      ],
      [
        { kind: "dayPrices" },
        [{ 1: 0, 2: 1800 }],
        [{ 2: -1 }, { weekday: 100 }],
      ],
      [{ kind: "privateText" }, ["Hall"], [4]],
    ]);
  });

  it("a datetime takes only a UTC time of a real day, and a listing date also takes empty", () => {
    expectRules([
      [
        { kind: "datetime" },
        ["", "2026-06-01T10:00:00.000Z"],
        ["2026-06-01T10:00", "2026-06-01T10:00+01:00", "2026-02-30T10:00Z"],
      ],
      [{ kind: "optionalDatetime" }, [null, "2026-06-01T10:00Z"], [""]],
    ]);
  });

  it("a rating takes a whole star count or none, and an address takes a web address or none", () => {
    expectRules([
      [{ kind: "rating" }, [null, 1, 5], [0, 6, 2.5, "3"]],
      [
        { kind: "optionalUrl" },
        [null, "https://example.com/r", "http://example.com"],
        ["ftp://example.com", "not an address", 4],
      ],
    ]);
  });

  it("a date takes only a real calendar day", () => {
    expectRules([
      [
        { kind: "date" },
        ["2026-02-28"],
        ["2026-02-30", "", "2026-06-01T10:00Z"],
      ],
    ]);
  });

  it("a contact list comes back tidy, and a bad entry names its rule", () => {
    const rule = (kind: "contactFields" | "dayPrices") =>
      fieldValueSchema({ key: "x", kind });
    expect([
      viewAnswer(rule("contactFields"), " email , phone "),
      viewAnswer(rule("contactFields"), "fax"),
      viewAnswer(rule("dayPrices"), { weekday: 100 }),
    ]).toEqual([
      accepted("email,phone"),
      refused("must be a known contact field"),
      refused("day count must be a positive whole number"),
    ]);
  });

  it("the API refusal names the field, with the rule for a date or a duration", () => {
    const refusals = FIELDS.map((field) => [field.key, apiRefusal(field)]);
    expect(Object.fromEntries(refusals)).toEqual({
      closesAt: "closes_at must be a UTC instant of a real calendar day",
      date: "date must be a UTC instant of a real calendar day",
      durationDays: `duration_days must be a whole number from 1 to ${MAX_DURATION_DAYS}`,
      isPublic: "is_public must be a boolean",
      name: "name has an invalid value",
      note: "note must be a string",
      seats: "seats has an invalid value",
      startDate: "start_date has an invalid value",
      unitPrice: "unit_price has an invalid value",
    });
  });

  it("wire views forward field-named refusals, transform nullable datetimes, and clean Markdown", () => {
    const views = apiFieldsOf([
      { key: "fields", kind: "contactFields" },
      { key: "date", kind: "datetime" },
      { key: "closesAt", kind: "optionalDatetime" },
      { key: "recurringInterval", kind: "recurringInterval" },
      { key: "seats", kind: "count", min: 1 },
      { key: "open", kind: "switch" },
      { key: "notes", kind: "text", markdown: true },
      { key: "description", kind: "privateText", markdown: true },
    ] as const);

    expect([
      viewAnswer(views.fields.create, 123),
      viewAnswer(views.date.create, 123),
      viewAnswer(views.date.create, null),
      viewAnswer(views.closes_at.create, 123),
      viewAnswer(views.closes_at.create, null),
      viewAnswer(views.recurring_interval.create, "quarterly"),
      viewAnswer(views.seats.create, 0),
      viewAnswer(views.seats.update, undefined),
      viewAnswer(views.open.create, false),
      viewAnswer(views.notes.create, "\n\n    code  \n"),
      viewAnswer(views.notes.create, 5),
      viewAnswer(views.description.create, "\n\n    block  \n"),
    ]).toEqual([
      refused("fields has an invalid value"),
      refused("date must be a UTC instant of a real calendar day"),
      accepted(""),
      refused("closes_at must be a UTC instant of a real calendar day"),
      accepted(null),
      refused("recurring_interval has an invalid value"),
      refused("seats has an invalid value"),
      accepted(undefined),
      accepted(false),
      accepted("    code"),
      refused("notes must be a string"),
      accepted("    block"),
    ]);
  });

  it("the transfer schema reads every field by input name, exactly", () => {
    const schema = transferSchema([
      { key: "name", kind: "name", required: true },
      { key: "maxQuantity", kind: "count", min: 1 },
    ] as const);

    expect([
      viewAnswer(schema, { maxQuantity: 2, name: " Hall " }),
      viewAnswer(schema, { name: "Hall" }),
      v.is(schema, { maxQuantity: 2 }),
      v.is(schema, { name: "Hall", webhook: "https://example.com" }),
      v.is(schema, { maxQuantity: 0, name: "Hall" }),
    ]).toEqual([
      accepted({ maxQuantity: 2, name: "Hall" }),
      accepted({ name: "Hall" }),
      false,
      false,
      false,
    ]);
  });
});
