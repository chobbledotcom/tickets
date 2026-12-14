/** The record of each field kind, read entry by entry. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { FIELD_KINDS } from "#shared/rest/field-kinds.ts";
import type { FieldKind } from "#shared/rest/field-specs.ts";
import { MAX_DURATION_DAYS } from "#types";
import { boxOf, ENTRIES, type Entry } from "./entries.ts";

/** What the entry answers for a fixed set of questions. */
const factsOf = ([kind, entry]: [FieldKind, Entry]) => [
  kind,
  {
    bodyRead: entry.bodyRead,
    capped: entry.capped,
    create: [
      entry.createValue(boxOf(kind)),
      entry.createValue(boxOf(kind, { default: true })),
    ],
    docs: [entry.docs(boxOf(kind)), entry.docs(boxOf(kind, { min: 1 }))],
    formRead: entry.formRead,
    newRow: [
      entry.newRow(boxOf(kind)),
      entry.newRow(boxOf(kind, { default: true })),
      entry.newRow(boxOf(kind, { default: ["monday"] })),
    ],
    nullValue: entry.nullValue("kept"),
    refusal: entry.refusal("box_name"),
    skips: [entry.transferSkip({}), entry.transferSkip({ 1: 500 })],
    wholeNumber: entry.wholeNumber,
  },
];

const TEXT = { form: "text" };
const TIME = { form: "time" };
const INVALID = "box_name has an invalid value";
const UTC = "box_name must be a UTC instant of a real calendar day";

/** The facts most kinds share, so each row names what differs. */
const plain = (docs: object, facts: object = {}) => ({
  bodyRead: "checked",
  capped: false,
  create: [undefined, undefined],
  docs: [docs, docs],
  formRead: "orDefault",
  newRow: [undefined, undefined, undefined],
  nullValue: "kept",
  refusal: INVALID,
  skips: [false, false],
  wholeNumber: false,
  ...facts,
});

const DECLARED = { newRow: [undefined, true, ["monday"]] };

const requiredText = plain(TEXT, {
  bodyRead: "requiredText",
  capped: true,
  formRead: "asSent",
});

describe("FIELD_KINDS", () => {
  it("each entry answers its own facts", () => {
    expect(Object.fromEntries(ENTRIES.map(factsOf))).toEqual({
      contactFields: plain(
        { form: "contact_fields" },
        { ...DECLARED, nullValue: "" },
      ),
      count: plain(
        { form: "whole_number", min: 0 },
        {
          ...DECLARED,
          docs: [
            { form: "whole_number", min: 0 },
            { form: "whole_number", min: 1 },
          ],
          formRead: "wholeNumber",
          wholeNumber: true,
        },
      ),
      date: plain(
        { form: "date" },
        { bodyRead: "date", formRead: "calendarDate" },
      ),
      datetime: plain(
        { form: "or_empty", of: TIME },
        {
          formRead: "localTime",
          newRow: ["", "", ""],
          nullValue: "",
          refusal: UTC,
        },
      ),
      dayPrices: plain(
        { form: "day_prices" },
        { nullValue: {}, skips: [true, false] },
      ),
      durationDays: plain(
        { form: "whole_number_range", max: MAX_DURATION_DAYS, min: 1 },
        {
          ...DECLARED,
          formRead: "wholeNumber",
          refusal: `box_name must be a whole number from 1 to ${MAX_DURATION_DAYS}`,
        },
      ),
      listingType: plain(
        { form: "one_of", names: ["standard", "daily"] },
        { ...DECLARED, nullValue: "" },
      ),
      name: requiredText,
      optionalCount: plain(
        {
          form: "or_null",
          of: {
            form: "whole_number_range",
            max: Number.MAX_SAFE_INTEGER,
            min: 0,
          },
        },
        {
          docs: [
            {
              form: "or_null",
              of: {
                form: "whole_number_range",
                max: Number.MAX_SAFE_INTEGER,
                min: 0,
              },
            },
            {
              form: "or_null",
              of: {
                form: "whole_number_range",
                max: Number.MAX_SAFE_INTEGER,
                min: 1,
              },
            },
          ],
          formRead: "asSent",
          newRow: [null, null, null],
          nullValue: null,
        },
      ),
      optionalDatetime: plain(
        { form: "or_null", of: TIME },
        { formRead: "optionalLocalTime", nullValue: "", refusal: UTC },
      ),
      optionalUrl: plain(
        { form: "or_null", of: TEXT },
        {
          capped: true,
          formRead: "webAddress",
          newRow: [null, null, null],
          nullValue: null,
        },
      ),
      price: plain({ form: "price" }, { ...DECLARED, formRead: "price" }),
      privateText: plain(TEXT, { newRow: ["", "", ""], nullValue: "" }),
      questionAnswerLevel: plain(
        { form: "one_of", names: ["booking", "listing", "quantity"] },
        { refusal: "box_name must be booking, listing, or quantity" },
      ),
      questionDisplayType: plain({
        form: "one_of",
        names: ["radio", "select", "free_text"],
      }),
      rating: plain(
        {
          form: "or_null",
          of: { form: "whole_number_range", max: 5, min: 1 },
        },
        { formRead: "asSent", newRow: [null, null, null], nullValue: null },
      ),
      recurringInterval: plain(
        {
          form: "or_empty",
          of: { form: "one_of", names: ["week", "month", "year"] },
        },
        { ...DECLARED, create: ["", ""], nullValue: "" },
      ),
      sealedText: requiredText,
      select: plain(
        { form: "one_of", names: ["a", "b"] },
        { ...DECLARED, nullValue: "" },
      ),
      switch: plain(
        { form: "switch" },
        {
          create: [false, true],
          formRead: "switch",
          newRow: [false, true, false],
        },
      ),
      text: plain(TEXT, { create: ["", ""], nullValue: "" }),
      weekdays: plain(
        {
          form: "list_of",
          of: {
            form: "one_of",
            names: [
              "Monday",
              "Tuesday",
              "Wednesday",
              "Thursday",
              "Friday",
              "Saturday",
              "Sunday",
            ],
          },
        },
        { formRead: "commaList", newRow: [undefined, undefined, ["monday"]] },
      ),
    });
  });

  it("a new weekday list does not share the declared array", () => {
    const declared = ["monday"];
    const box = boxOf("weekdays", { default: declared });
    expect(FIELD_KINDS.weekdays.newRow(box)).not.toBe(declared);
  });
});
