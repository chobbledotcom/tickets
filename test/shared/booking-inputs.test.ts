import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  ADJUSTMENT_DESCRIPTION_LIMIT,
  AdjustmentItemSchema,
  formatIndexedIssue,
  LinePriceSchema,
  PaymentItemSchema,
  quantityOverCap,
  UpdateAdjustmentItemSchema,
} from "#features/attendees/booking-inputs.ts";

const parseField = <Schema extends v.GenericSchema>(
  key: string,
  schema: Schema,
  value: unknown,
) => {
  const result = v.safeParse(v.object({ [key]: schema }), { [key]: value });
  return result.success
    ? { ok: true, value: (result.output as Record<string, unknown>)[key] }
    : { error: formatIndexedIssue(result.issues[0]), ok: false };
};

describe("booking-inputs", () => {
  it("checks per-purchase quantity caps", () => {
    expect(quantityOverCap(3, 2)).toBe(true);
    expect(quantityOverCap(2, 2)).toBe(false);
  });

  it("leaves non-indexed or pathless issues unchanged", () => {
    const plain = v.safeParse(v.string("plain message"), 5);
    expect(plain.success ? "" : formatIndexedIssue(plain.issues[0])).toBe(
      "plain message",
    );
    const noArray = v.safeParse(v.object({ x: v.string("{at} bad") }), {
      x: 5,
    });
    expect(noArray.success ? "" : formatIndexedIssue(noArray.issues[0])).toBe(
      "{at} bad",
    );
  });

  it("parses optional non-negative whole line prices", () => {
    const linePrice = v.array(v.object({ price: LinePriceSchema }));
    expect(parseField("lines", linePrice, [{}])).toEqual({
      ok: true,
      value: [{ price: undefined }],
    });
    expect(
      parseField("lines", linePrice, [{ price: 0 }, { price: 500 }]),
    ).toEqual({
      ok: true,
      value: [{ price: 0 }, { price: 500 }],
    });
    for (const invalid of [-1, 1.5, "100", null]) {
      expect(parseField("lines", linePrice, [{ price: invalid }])).toEqual({
        error: "lines[0].price must be a whole number of pence or cents from 0",
        ok: false,
      });
    }
  });

  it("parses payment lists and refuses malformed entries", () => {
    const payments = v.array(PaymentItemSchema, "payments must be an array");
    expect(parseField("payments", payments, 5)).toEqual({
      error: "payments must be an array",
      ok: false,
    });
    expect(
      parseField("payments", payments, [{ amount: 100 }, { amount: 250 }]),
    ).toEqual({
      ok: true,
      value: [100, 250],
    });
    for (const bad of [{ amount: 0 }, { amount: -5 }, { amount: 1.5 }, 5]) {
      expect(parseField("payments", payments, [bad])).toEqual({
        error:
          "payments[0].amount must be a positive whole number of pence or cents",
        ok: false,
      });
    }
  });

  it("parses adjustments and drops an explicit undefined taxable field", () => {
    const adjustments = v.array(
      AdjustmentItemSchema,
      "adjustments must be an array",
    );
    expect(parseField("adjustments", adjustments, "nope")).toEqual({
      error: "adjustments must be an array",
      ok: false,
    });
    const parsed = parseField("adjustments", adjustments, [
      { amount: 100, description: "Delivery" },
      { amount: 200, description: "Handling", taxable: undefined },
      { amount: 300, description: "Taxed", taxable: true },
      { amount: -50, description: "Goodwill", taxable: false },
    ]);
    expect(parsed).toEqual({
      ok: true,
      value: [
        { amount: 100, description: "Delivery" },
        { amount: 200, description: "Handling" },
        { amount: 300, description: "Taxed", taxable: true },
        { amount: -50, description: "Goodwill", taxable: false },
      ],
    });
    if (parsed.ok) {
      const items = parsed.value as object[];
      expect("taxable" in items[0]!).toBe(false);
      expect("taxable" in items[1]!).toBe(false);
    }
  });

  it("refuses malformed adjustment entries with exact messages", () => {
    const adjustments = v.array(AdjustmentItemSchema);
    const cases: readonly (readonly [unknown, string])[] = [
      [null, "adjustments[0] must name a description and an amount"],
      [5, "adjustments[0] must name a description and an amount"],
      [[], "adjustments[0] must name a description and an amount"],
      [
        { amount: 100, description: "" },
        "adjustments[0].description must be text",
      ],
      [
        {
          amount: 100,
          description: "x".repeat(ADJUSTMENT_DESCRIPTION_LIMIT + 1),
        },
        `adjustments[0].description must be ${ADJUSTMENT_DESCRIPTION_LIMIT} characters or fewer`,
      ],
      [
        { amount: 0, description: "Zero" },
        "adjustments[0].amount must be a whole number of pence or cents, not zero",
      ],
      [
        { amount: 1.5, description: "Fraction" },
        "adjustments[0].amount must be a whole number of pence or cents, not zero",
      ],
      [
        { amount: 100, description: "Bad flag", taxable: "yes" },
        "adjustments[0].taxable must be true or false",
      ],
      [
        { amount: -100, description: "Goodwill", taxable: true },
        "adjustments[0].taxable only applies to a charge, not a writeoff",
      ],
    ];
    for (const [entry, error] of cases) {
      expect(parseField("adjustments", adjustments, [entry])).toEqual({
        error,
        ok: false,
      });
    }
  });

  it("refuses taxable adjustments on update", () => {
    const updateAdjustments = v.array(UpdateAdjustmentItemSchema);
    expect(
      parseField("adjustments", updateAdjustments, [
        { amount: 50, description: "Plain" },
        { amount: 100, description: "Taxed", taxable: true },
      ]),
    ).toEqual({
      error: "adjustments[1].taxable only applies when a booking is created",
      ok: false,
    });
  });
});
