/** The value rule and the wire views of each field kind. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import type { FieldKind } from "#shared/rest/field-specs.ts";
import { textClean } from "#shared/rest/kind-schemas.ts";
import { MAX_DURATION_DAYS } from "#types";
import { boxOf, ENTRIES, type Entry } from "./entries.ts";

/** The parsed value, or the first issue message the schema answers. */
const outcome = (schema: v.GenericSchema, value: unknown): unknown => {
  const result = v.safeParse(schema, value);
  return result.success ? result.output : result.issues[0].message;
};

/** A value each rule takes, then the values it refuses. */
const SAMPLES: Record<FieldKind, [good: unknown, ...bad: unknown[]]> = {
  contactFields: [" email , phone ", "email,fax", 42],
  count: [1, 0],
  date: ["2026-02-28", "2026-02-30"],
  datetime: ["", "2026-02-30T10:00:00.000Z", 42],
  dayPrices: [{ 1: 0, 2: 1800 }, { 0: 100 }, { [MAX_DURATION_DAYS + 1]: 100 }],
  durationDays: [MAX_DURATION_DAYS, 0, MAX_DURATION_DAYS + 1],
  listingType: ["daily", "weekly"],
  name: [" Hall ", "  "],
  optionalCount: [null, -1, 0, 0.5],
  optionalDatetime: [null, "", 42],
  optionalUrl: ["https://example.com", "ftp://example.com"],
  price: [0, -1],
  privateText: ["", 4],
  questionAnswerLevel: ["listing", "line"],
  questionDisplayType: ["radio", "checkbox"],
  rating: [5, 6],
  recurringInterval: ["", "fortnight"],
  sealedText: [" Secret ", ""],
  select: ["a", "z"],
  switch: [false, "yes"],
  text: ["", null],
  weekdays: [["Monday"], ["monday"]],
};

/** The rule's answers: its good value, each bad value, and whether each bad
 *  value answers the API body's own message, even an empty one. */
const ruleAnswers = ([kind, entry]: [FieldKind, Entry]) => {
  const box = boxOf(kind, { min: 1 });
  const [good, ...bad] = SAMPLES[kind];
  const answersWith = (message: string) =>
    bad.every((value) => outcome(entry.value(message, box), value) === message);
  return [
    kind,
    [
      outcome(entry.value(undefined, box), good),
      ...bad.map((value) => outcome(entry.value(undefined, box), value)),
      answersWith("API message") && answersWith(""),
    ],
  ];
};

/** The create and update view answers for a missing value and a bad one. */
const viewAnswers = ([kind, entry]: [FieldKind, Entry]) => {
  const views = entry.view(boxOf(kind), entry);
  const bad = SAMPLES[kind][1];
  return [
    kind,
    [
      outcome(views.create, undefined),
      outcome(views.create, bad),
      outcome(views.update, bad),
    ],
  ];
};

describe("FIELD_KINDS rules", () => {
  it("each rule takes its good value and refuses its bad ones", () => {
    expect(Object.fromEntries(ENTRIES.map(ruleAnswers))).toEqual({
      contactFields: [
        "email,phone",
        "must be a known contact field",
        "must be a known contact field",
        true,
      ],
      count: [1, "Invalid value: Expected >=1 but received 0", true],
      date: ["2026-02-28", "Date is not a real calendar day", false],
      datetime: [
        "",
        "must be a UTC instant of a real calendar day",
        "must be a UTC instant of a real calendar day",
        true,
      ],
      dayPrices: [
        { "1": 0, "2": 1800 },
        "day count must be a positive whole number",
        `day count must be between 1 and ${MAX_DURATION_DAYS}`,
        true,
      ],
      durationDays: [
        MAX_DURATION_DAYS,
        "Invalid value: Expected >=1 but received 0",
        `must be at most ${MAX_DURATION_DAYS} days`,
        true,
      ],
      listingType: [
        "daily",
        'Invalid type: Expected ("standard" | "daily") but received "weekly"',
        true,
      ],
      name: ["Hall", "Invalid length: Expected !0 but received 0", false],
      optionalCount: [
        null,
        "Invalid value: Expected >=1 but received -1",
        "Invalid value: Expected >=1 but received 0",
        "Invalid safe integer: Received 0.5",
        true,
      ],
      optionalDatetime: [
        null,
        "must be a UTC instant of a real calendar day",
        "must be a UTC instant of a real calendar day",
        true,
      ],
      optionalUrl: [
        "https://example.com",
        'Invalid input: Received "ftp://example.com"',
        true,
      ],
      price: [0, "Invalid value: Expected >=0 but received -1", true],
      privateText: ["", "Invalid type: Expected string but received 4", true],
      questionAnswerLevel: [
        "listing",
        'Invalid type: Expected ("booking" | "listing" | "quantity") but received "line"',
        true,
      ],
      questionDisplayType: [
        "radio",
        'Invalid type: Expected ("radio" | "select" | "free_text") but received "checkbox"',
        false,
      ],
      rating: [5, "Invalid input: Received 6", true],
      recurringInterval: [
        "",
        'Invalid type: Expected ("" | "week" | "month" | "year") but received "fortnight"',
        true,
      ],
      sealedText: [
        "Secret",
        "Invalid length: Expected !0 but received 0",
        false,
      ],
      select: [
        "a",
        'Invalid type: Expected ("a" | "b") but received "z"',
        true,
      ],
      switch: [
        false,
        'Invalid type: Expected boolean but received "yes"',
        true,
      ],
      text: ["", "Invalid type: Expected string but received null", true],
      weekdays: [
        ["Monday"],
        'Invalid type: Expected ("Monday" | "Tuesday" | "Wednesday" | "Thursday" | "Friday" | "Saturday" | "Sunday") but received "monday"',
        true,
      ],
    });
  });

  it("each kind's views answer a missing value and a bad one", () => {
    expect(Object.fromEntries(ENTRIES.map(viewAnswers))).toEqual({
      contactFields: [
        undefined,
        "box_name has an invalid value",
        "box_name has an invalid value",
      ],
      count: [undefined, 0, 0],
      date: [
        "box_name is required",
        "box_name has an invalid value",
        "box_name has an invalid value",
      ],
      datetime: [
        undefined,
        "box_name must be a UTC instant of a real calendar day",
        "box_name must be a UTC instant of a real calendar day",
      ],
      dayPrices: [
        undefined,
        "box_name has an invalid value",
        "box_name has an invalid value",
      ],
      durationDays: [
        undefined,
        `box_name must be a whole number from 1 to ${MAX_DURATION_DAYS}`,
        `box_name must be a whole number from 1 to ${MAX_DURATION_DAYS}`,
      ],
      listingType: [
        undefined,
        "box_name has an invalid value",
        "box_name has an invalid value",
      ],
      name: [
        "box_name is required",
        "box_name is required",
        "box_name cannot be empty",
      ],
      optionalCount: [
        undefined,
        "box_name has an invalid value",
        "box_name has an invalid value",
      ],
      optionalDatetime: [
        undefined,
        "box_name must be a UTC instant of a real calendar day",
        "box_name must be a UTC instant of a real calendar day",
      ],
      optionalUrl: [
        undefined,
        "box_name has an invalid value",
        "box_name has an invalid value",
      ],
      price: [
        undefined,
        "box_name has an invalid value",
        "box_name has an invalid value",
      ],
      privateText: [
        undefined,
        "box_name has an invalid value",
        "box_name has an invalid value",
      ],
      questionAnswerLevel: [
        undefined,
        "box_name must be booking, listing, or quantity",
        "box_name must be booking, listing, or quantity",
      ],
      questionDisplayType: [
        "box_name is required",
        "Display as must be radio buttons, a select box, or free text",
        "Display as must be radio buttons, a select box, or free text",
      ],
      rating: [
        undefined,
        "box_name has an invalid value",
        "box_name has an invalid value",
      ],
      recurringInterval: [
        undefined,
        "box_name has an invalid value",
        "box_name has an invalid value",
      ],
      sealedText: [
        "box_name is required",
        "box_name is required",
        "box_name cannot be empty",
      ],
      select: [
        undefined,
        "box_name has an invalid value",
        "box_name has an invalid value",
      ],
      switch: [
        undefined,
        "box_name must be a boolean",
        "box_name must be a boolean",
      ],
      text: [
        undefined,
        "box_name must be a string",
        "box_name must be a string",
      ],
      weekdays: [
        undefined,
        "box_name has an invalid value",
        "box_name has an invalid value",
      ],
    });
  });

  it("a Markdown text keeps the indentation of its first line", () => {
    const text = "\n    code  \n";
    expect([
      textClean(boxOf("text", { markdown: true }))(text),
      textClean(boxOf("text"))(text),
    ]).toEqual(["    code", "code"]);
  });
});
