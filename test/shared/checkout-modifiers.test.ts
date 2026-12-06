import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  allocateDiscount,
  applyModifiers,
  lineListPrice,
  type PricedLine,
} from "#shared/checkout-pricing.ts";
import type { CheckoutItem, ModifierSpec } from "#shared/payments.ts";

const modifier = (overrides: Partial<ModifierSpec> = {}): ModifierSpec => ({
  id: 1,
  kind: "fixed",
  listingIds: null,
  name: "Add-on",
  quantity: 1,
  trigger: "automatic",
  value: 500,
  ...overrides,
});

const item = (overrides: Partial<CheckoutItem> = {}): CheckoutItem => ({
  listingId: 1,
  name: "General",
  quantity: 1,
  slug: "general",
  unitPrice: 1000,
  ...overrides,
});

const line = (overrides: Partial<PricedLine> = {}): PricedLine => ({
  chargedUnitAmount: 1000,
  item: item(),
  quantity: 1,
  ...overrides,
});

describe("applyModifiers", () => {
  const lines: PricedLine[] = [
    line({
      chargedUnitAmount: 1000,
      item: item({ listingId: 1 }),
      quantity: 2,
    }),
    line({
      chargedUnitAmount: 2500,
      item: item({ listingId: 2, slug: "vip" }),
      quantity: 1,
    }),
  ];

  test("charges a percentage on the whole-order subtotal", () => {
    const result = applyModifiers(lines, [
      modifier({ kind: "percent", listingIds: null, value: 10 }),
    ]);
    expect(result.extras).toEqual([
      { amount: 450, key: "mod:1", name: "Add-on", quantity: 1 },
    ]);
    expect(result.applications).toEqual([
      {
        amountApplied: 450,
        delta: 450,
        modifierId: 1,
        name: "Add-on",
        quantity: 1,
        scopedSubtotal: 4500,
      },
    ]);
    expect(result.modifierTotal).toBe(450);
  });

  test("scopes a percentage to only the listed items", () => {
    const result = applyModifiers(lines, [
      modifier({ kind: "percent", listingIds: [1], value: 10 }),
    ]);
    expect(result.extras[0]!.amount).toBe(200);
    expect(result.applications[0]).toEqual({
      amountApplied: 200,
      delta: 200,
      modifierId: 1,
      name: "Add-on",
      quantity: 1,
      scopedSubtotal: 2000,
    });
    expect(result.modifierTotal).toBe(200);
  });

  test("scopes a percentage across a group-sized listing set", () => {
    const result = applyModifiers(lines, [
      modifier({ kind: "percent", listingIds: [1, 2], value: 10 }),
    ]);
    expect(result.applications[0]).toEqual({
      amountApplied: 450,
      delta: 450,
      modifierId: 1,
      name: "Add-on",
      quantity: 1,
      scopedSubtotal: 4500,
    });
    expect(result.modifierTotal).toBe(450);
  });

  test("multiplies a fixed add-on by its quantity in the total", () => {
    const result = applyModifiers(lines, [
      modifier({ kind: "fixed", quantity: 3, value: 500 }),
    ]);
    expect(result.extras[0]).toEqual({
      amount: 500,
      key: "mod:1",
      name: "Add-on",
      quantity: 3,
    });
    expect(result.applications).toEqual([
      {
        amountApplied: 1500,
        delta: 1500,
        modifierId: 1,
        name: "Add-on",
        quantity: 3,
        scopedSubtotal: 4500,
      },
    ]);
    expect(result.modifierTotal).toBe(1500);
  });

  test("treats a zero-delta modifier as a no-op", () => {
    const result = applyModifiers(lines, [
      modifier({ kind: "percent", value: 0 }),
    ]);
    expect(result.extras).toEqual([]);
    expect(result.lines).toEqual(lines);
    expect(result.applications).toEqual([
      {
        amountApplied: 0,
        delta: 0,
        modifierId: 1,
        name: "Add-on",
        quantity: 1,
        scopedSubtotal: 4500,
      },
    ]);
    expect(result.modifierTotal).toBe(0);
  });

  test("reduces only the in-scope lines for a scoped discount", () => {
    const result = applyModifiers(lines, [
      modifier({ kind: "percent", listingIds: [1], value: -10 }),
    ]);
    expect(result.lines).toEqual([
      { chargedUnitAmount: 900, item: item({ listingId: 1 }), quantity: 2 },
      {
        chargedUnitAmount: 2500,
        item: item({ listingId: 2, slug: "vip" }),
        quantity: 1,
      },
    ]);
    expect(result.applications).toEqual([
      {
        amountApplied: 200,
        delta: -200,
        modifierId: 1,
        name: "Add-on",
        quantity: 1,
        scopedSubtotal: 2000,
      },
    ]);
    expect(result.modifierTotal).toBe(-200);
  });

  test("records only the clamped amount for an oversized discount", () => {
    const result = applyModifiers(
      [line({ quantity: 2 })],
      [modifier({ kind: "fixed", value: -5000 })],
    );
    expect(result.lines).toEqual([
      { chargedUnitAmount: 0, item: item(), quantity: 2 },
    ]);
    expect(result.applications).toEqual([
      {
        amountApplied: 2000,
        delta: -2000,
        modifierId: 1,
        name: "Add-on",
        quantity: 1,
        scopedSubtotal: 2000,
      },
    ]);
    expect(result.modifierTotal).toBe(-2000);
  });
});

describe("allocateDiscount", () => {
  test("is a no-op for a zero amount", () => {
    expect(allocateDiscount([100, 200], 0)).toEqual([100, 200]);
  });

  test("is a no-op when there is nothing to discount", () => {
    expect(allocateDiscount([0, 0], 50)).toEqual([0, 0]);
  });

  test("removes exactly the discount, proportionally", () => {
    expect(allocateDiscount([1000, 1000, 2500], 450)).toEqual([900, 900, 2250]);
  });

  test("hands leftover minor units to the largest remainders", () => {
    expect(allocateDiscount([1000, 1000, 1000], 100)).toEqual([966, 967, 967]);
  });

  test("clamps a discount larger than the total to zero", () => {
    expect(allocateDiscount([100, 100], 500)).toEqual([0, 0]);
  });
});

describe("lineListPrice", () => {
  test("is unit price multiplied by quantity (gross list price)", () => {
    expect(
      lineListPrice(line({ item: item({ unitPrice: 500 }), quantity: 4 })),
    ).toBe(2000);
  });
});
