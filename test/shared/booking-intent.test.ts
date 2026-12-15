import { assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  BookingIntentSchema,
  type BookingItem,
} from "#shared/booking-intent.ts";

/** A minimal booking line that satisfies every schema rule; spread and override
 * one field per case to probe a single boundary in isolation. Every line is
 * checked the way production checks one — as the single line of a whole
 * booking — so these cases exercise the real parser, not a piece of it. */
const validItem: BookingItem = { e: 1, p: 0, q: 1 };

/** The smallest booking a payment can carry. */
const validIntent = {
  address: "",
  date: null,
  email: "buyer@example.com",
  items: [validItem],
  modifiers: [],
  name: "Buyer",
  phone: "",
  special_instructions: "",
};

const oneLineBooking = (item: Record<string, unknown>) => ({
  ...validIntent,
  items: [item],
});
const acceptsLine = (item: Record<string, unknown>) =>
  v.is(BookingIntentSchema, oneLineBooking({ ...validItem, ...item }));

describe("booking line validation", () => {
  const cases: readonly (readonly [
    string,
    Record<string, unknown>,
    boolean,
  ])[] = [
    ["a minimal signed line", {}, true],
    ["a package edge", { k: "p", r: 1 }, true],
    ["a group edge", { k: "g", r: 2 }, true],
    ["an edge kind without a group id", { k: "p" }, false],
    ["a group id without an edge kind", { r: 1 }, false],
    ["an unknown edge kind", { k: "x", r: 1 }, false],
    ["a zero listing id", { e: 0 }, false],
    ["a negative listing id", { e: -1 }, false],
    ["a fractional listing id", { e: 1.5 }, false],
    ["a zero quantity", { q: 0 }, true],
    ["a negative quantity", { q: -1 }, false],
    ["a fractional quantity", { q: 1.5 }, false],
    ["a negative total", { p: -250 }, true],
    ["a fractional total", { p: 12.5 }, false],
    ["an infinite total", { p: Number.POSITIVE_INFINITY }, false],
    ["a non-numeric total", { p: Number.NaN }, false],
    ["a zero group id", { k: "p", r: 0 }, false],
    ["a fractional group id", { k: "p", r: 1.5 }, false],
  ];
  for (const [label, fields, allowed] of cases) {
    it(`${allowed ? "accepts" : "refuses"} ${label}`, () => {
      expect(acceptsLine(fields)).toBe(allowed);
    });
  }

  it("the paired-edge-tag rejection carries its explanatory message", () => {
    const result = v.safeParse(
      BookingIntentSchema,
      oneLineBooking({ ...validItem, k: "p" }),
    );
    expect(result.success).toBe(false);
    assertArrayIncludes(result.issues?.map((issue) => issue.message) ?? [], [
      "edge tag k and r must both be present or both absent",
    ]);
  });
});

describe("how many lines a booking may carry", () => {
  it("accepts several valid lines", () => {
    expect(
      v.is(BookingIntentSchema, {
        ...validIntent,
        items: [validItem, { ...validItem, e: 2 }],
      }),
    ).toBe(true);
  });

  it("refuses a booking with no lines at all", () => {
    expect(v.is(BookingIntentSchema, { ...validIntent, items: [] })).toBe(
      false,
    );
  });

  it("refuses every line when one of them is bad", () => {
    expect(
      v.is(BookingIntentSchema, {
        ...validIntent,
        items: [validItem, { ...validItem, e: 0 }],
      }),
    ).toBe(false);
  });
});

const acceptsIntent = (extra: Record<string, unknown>) =>
  v.is(BookingIntentSchema, { ...validIntent, ...extra });

describe("what a booking a payment carries may be", () => {
  it("accepts the smallest booking", () => {
    expect(acceptsIntent({})).toBe(true);
  });

  // Answers are filed under a listing id. A key in any other shape matches no
  // listing, so those answers would be dropped without a word after paying.
  const cases: readonly (readonly [string, string, boolean])[] = [
    ["a listing id", "12", true],
    ["a listing id with a leading zero", "012", false],
    ["a name instead of an id", "listing-12", false],
    ["nothing at all", "", false],
    ["a listing id with spaces around it", " 12 ", false],
  ];
  for (const [name, key, allowed] of cases) {
    it(`${allowed ? "accepts" : "refuses"} answers filed under ${name}`, () => {
      expect(acceptsIntent({ listingAnswerIds: { [key]: [1] } })).toBe(allowed);
    });
  }

  it("accepts structured free-text answers alongside a booking", () => {
    const textAnswers = {
      booking: [{ questionId: 1, text: "Window seat" }],
      lines: [
        {
          listingId: 12,
          packageGroupId: 0,
          parentListingId: 0,
          questionId: 2,
          text: "Ava",
          unit: 1,
        },
      ],
    };
    const parsed = v.parse(BookingIntentSchema, {
      ...validIntent,
      textAnswers,
    });
    expect(parsed.textAnswers).toEqual(textAnswers);
  });

  for (const textAnswers of [
    { "3": "Yes" },
    { booking: [{ questionId: "3", text: "Yes" }] },
    { booking: [{ questionId: 3 }] },
    { booking: [{ questionId: 3, s: 5, text: "Yes" }] },
  ]) {
    it(`rejects invalid booking text ${JSON.stringify(textAnswers)}`, () => {
      expect(acceptsIntent({ textAnswers })).toBe(false);
    });
  }

  it("accepts paying off a balance with the one line it owes", () => {
    expect(acceptsIntent({ balanceAttendeeId: 1 })).toBe(true);
  });

  it("refuses paying off a balance with something added on top", () => {
    // Settling clears the line's own amount, so an add-on would be charged for
    // and then left out of the money record entirely.
    expect(
      acceptsIntent({ balanceAttendeeId: 1, modifiers: [{ i: 3, q: 1 }] }),
    ).toBe(false);
  });

  it("refuses paying off a balance that carries a second line", () => {
    // Only the balance line is settled, so a second line would be charged for
    // and then neither booked nor given back.
    expect(
      acceptsIntent({ balanceAttendeeId: 1, items: [validItem, validItem] }),
    ).toBe(false);
  });

  it("refuses a deposit nobody can read", () => {
    expect(acceptsIntent({ reservationAmount: "half of it" })).toBe(false);
  });

  it("accepts a deposit written as a share of the price", () => {
    expect(acceptsIntent({ reservationAmount: "10%" })).toBe(true);
  });
});
