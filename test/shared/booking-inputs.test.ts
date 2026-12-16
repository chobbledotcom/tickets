import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  ADJUSTMENT_DESCRIPTION_LIMIT,
  isValidAdjustmentAmount,
  parseAdjustments,
  parseLinePrice,
  parsePayments,
  parseReceipts,
  quantityOverCap,
} from "#shared/booking-inputs.ts";

describe("booking-inputs", () => {
  it("checks per-purchase quantity caps and adjustment amounts", () => {
    expect(quantityOverCap(3, 2)).toBe(true);
    expect(quantityOverCap(2, 2)).toBe(false);
    expect(isValidAdjustmentAmount(100)).toBe(true);
    expect(isValidAdjustmentAmount(-50)).toBe(true);
    expect(isValidAdjustmentAmount(0)).toBe(false);
    expect(isValidAdjustmentAmount(1.5)).toBe(false);
  });

  it("parses optional non-negative whole line prices", () => {
    expect(parseLinePrice(undefined, "lines[0]")).toEqual({
      ok: true,
      value: undefined,
    });
    expect(parseLinePrice(0, "lines[0]")).toEqual({ ok: true, value: 0 });
    expect(parseLinePrice(500, "lines[0]")).toEqual({ ok: true, value: 500 });
    for (const invalid of [-1, 1.5, "100", null]) {
      expect(parseLinePrice(invalid, "lines[0]")).toEqual({
        error: "lines[0].price must be a whole number of pence or cents from 0",
        ok: false,
      });
    }
  });

  it("parses payment lists and refuses malformed entries", () => {
    expect(parsePayments(undefined)).toEqual({ ok: true, value: [] });
    expect(parsePayments(5)).toEqual({
      error: "payments must be an array",
      ok: false,
    });
    expect(parsePayments([{ amount: 100 }, { amount: 250 }])).toEqual({
      ok: true,
      value: [100, 250],
    });
    for (const bad of [{ amount: 0 }, { amount: -5 }, { amount: 1.5 }, 5]) {
      expect(parsePayments([bad])).toEqual({
        error:
          "payments[0].amount must be a positive whole number of pence or cents",
        ok: false,
      });
    }
  });

  it("parses adjustments and drops an explicit undefined taxable field", () => {
    expect(parseAdjustments(undefined)).toEqual({ ok: true, value: [] });
    expect(parseAdjustments("nope")).toEqual({
      error: "adjustments must be an array",
      ok: false,
    });
    const parsed = parseAdjustments([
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
      expect("taxable" in parsed.value[0]!).toBe(false);
      expect("taxable" in parsed.value[1]!).toBe(false);
    }
  });

  it("refuses malformed adjustment entries with exact messages", () => {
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
        { amount: 100, description: "Bad flag", taxable: "yes" },
        "adjustments[0].taxable must be true or false",
      ],
      [
        { amount: -100, description: "Goodwill", taxable: true },
        "adjustments[0].taxable only applies to a charge, not a writeoff",
      ],
    ];
    for (const [entry, error] of cases) {
      expect(parseAdjustments([entry])).toEqual({ error, ok: false });
    }
  });

  it("parses combined receipts and returns the first refusal", () => {
    expect(
      parseReceipts(
        [{ amount: 500 }],
        [{ amount: -100, description: "Credit" }],
      ),
    ).toEqual({
      ok: true,
      value: {
        adjustments: [{ amount: -100, description: "Credit" }],
        payments: [500],
      },
    });
    expect(parseReceipts(5, [{ amount: 100, description: "Fee" }])).toEqual({
      error: "payments must be an array",
      ok: false,
    });
    expect(parseReceipts([{ amount: 500 }], "bad")).toEqual({
      error: "adjustments must be an array",
      ok: false,
    });
  });
});
