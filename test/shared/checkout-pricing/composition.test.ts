import { expect } from "@std/expect";
import { describe } from "@std/testing/bdd";
import { range, sum } from "#fp";
import {
  type ExtraLine,
  priceCheckout,
  ticketPaymentBreakdown,
} from "#shared/checkout-pricing.ts";
import type { CheckoutIntent, ModifierSpec } from "#shared/payments.ts";
import { NO_TAX } from "#shared/tax/types.ts";
import { exactShares } from "#test/shared/exact-shares.ts";
import { checkoutIntent, checkoutItem } from "#test-utils/checkout-items.ts";
import { testWithSetting } from "#test-utils/settings.ts";
import { modifier } from "./fixtures.ts";

const settings = { booking_fee: "5", currency: "GBP" };

type Effect = {
  basis: number;
  delta: number;
  spec: ModifierSpec;
};

type Charge = {
  balance: number;
  effects: Effect[];
  subtotal: number;
  units: number[][];
};

const expectCharge = (
  intent: CheckoutIntent,
  { balance, effects, subtotal, units }: Charge,
  fee = Number((BigInt(subtotal) + 10n) / 20n),
): void => {
  const order = priceCheckout(intent);
  const { paidByItem, remainingBalance } = ticketPaymentBreakdown(intent);
  // Two paths can sell the same listing. The original item identifies each.
  const charges = order.lines.flatMap((line) =>
    Array.from({ length: line.quantity }, () => [
      intent.items.indexOf(line.item),
      line.chargedUnitAmount,
    ]),
  );
  const expected = units.flatMap((prices, index) =>
    prices.toSorted((a, b) => b - a).map((price) => [index, price]),
  );
  expect(charges).toEqual(expected);
  expect(paidByItem.size).toBe(intent.items.length);
  expect(intent.items.map((entry) => paidByItem.get(entry))).toEqual(
    units.map(sum),
  );
  expect(order.modifierApplications).toEqual(
    effects.map(({ delta, spec }) => ({
      amountApplied: Math.abs(delta),
      delta,
      modifierId: spec.id,
      name: spec.name,
      quantity: spec.quantity,
    })),
  );
  // A 100% charge before each rule exposes its basis after earlier discounts.
  const scopes = priceCheckout({
    ...intent,
    modifiers: effects.flatMap<ModifierSpec>(({ spec }) => [
      { ...spec, id: spec.id + 100, kind: "percent", quantity: 1, value: 100 },
      spec,
    ]),
  });
  expect(scopes.modifierApplications.map((item) => item.delta)).toEqual(
    effects.flatMap(({ basis, delta }) => [basis, delta]),
  );
  const extras: ExtraLine[] = intent.reservationAmount
    ? []
    : effects
        .filter((effect) => effect.delta > 0)
        .map(({ delta, spec }) => ({
          amount: delta / spec.quantity,
          key: `mod:${spec.id}`,
          name: spec.name,
          quantity: spec.quantity,
        }));
  const feeLine = { amount: fee, key: "fee", name: "Order fee", quantity: 1 };
  expect(order.extras).toEqual(fee > 0 ? [...extras, feeLine] : extras);
  expect(order.tax.total).toBe(subtotal);
  expect(remainingBalance).toBe(balance);
  expect(order.total + remainingBalance).toBe(subtotal + fee);
  const extraTotal = sum(order.extras.map((e) => e.amount * e.quantity));
  expect(order.total).toBe(sum(units.map(sum)) + extraTotal);
};

const expectScopedDiscount = (
  unitPrice: number,
  quantity: number,
  discount: number,
  count: number,
): void => {
  // The two paths for listing 1 cost 1024 together. The middle item is exempt.
  const lastPrice = 1024 - unitPrice * quantity;
  const items = [
    checkoutItem({ quantity, unitPrice }),
    checkoutItem({ listingId: 2, quantity: 2, unitPrice }),
    checkoutItem({ unitPrice: lastPrice }),
  ];
  const spec = modifier({
    listingIds: [1],
    quantity: count,
    trigger: "optional",
    value: -discount,
  });
  const removed = Math.min(1024, discount * count);
  const weights = [...range(0, quantity).map(() => unitPrice), lastPrice];
  const shares = exactShares(weights, removed);
  const after = weights.map((price, index) => price - shares[index]!);
  const intent = checkoutIntent({
    items,
    modifiers: [spec],
    taxPolicy: NO_TAX,
  });
  expectCharge(intent, {
    balance: 0,
    effects: [{ basis: 1024, delta: -removed, spec }],
    subtotal: 1024 + 2 * unitPrice - removed,
    units: [
      after.slice(0, quantity),
      [unitPrice, unitPrice],
      [after[quantity]!],
    ],
  });
};

// Prices per unit on listings 1 and 2 after each successive rule.
const steps = [
  {
    basis: 2000,
    delta: -200,
    prices: [450, 450],
    spec: modifier({ id: 1, kind: "percent", value: -10 }),
  },
  {
    basis: 2000,
    delta: -200,
    prices: [400, 400],
    spec: modifier({ id: 2, kind: "percent", value: -10 }),
  },
  {
    basis: 1500,
    delta: -300,
    prices: [300, 400],
    spec: modifier({ id: 3, kind: "multiply", listingIds: [1], value: 0.8 }),
  },
  {
    basis: 2000,
    delta: -130,
    prices: [270, 360],
    spec: modifier({ id: 4, quantity: 2, trigger: "optional", value: -65 }),
  },
  {
    basis: 500,
    delta: 110,
    prices: [270, 360],
    spec: modifier({
      id: 5,
      listingIds: [2],
      quantity: 2,
      trigger: "optional",
      value: 55,
    }),
  },
  {
    basis: 1500,
    delta: 300,
    prices: [270, 360],
    spec: modifier({
      id: 6,
      kind: "percent",
      listingIds: [1],
      quantity: 2,
      trigger: "optional",
      value: 10,
    }),
  },
  {
    basis: 2000,
    delta: 0,
    prices: [270, 360],
    spec: modifier({ id: 7, kind: "percent", value: 0 }),
  },
  {
    basis: 500,
    delta: -360,
    prices: [270, 0],
    spec: modifier({ id: 8, listingIds: [2], value: -1000 }),
  },
] as const;

const expectComposition = (length: number): void => {
  const effects = steps.slice(0, length);
  const subtotal = 2000 + sum(effects.map((effect) => effect.delta));
  const [first, second] = effects.at(-1)?.prices ?? ([500, 500] as const);
  const intent = checkoutIntent({
    items: [
      checkoutItem({ quantity: 2, unitPrice: 500 }),
      checkoutItem({ listingId: 2, unitPrice: 500 }),
      checkoutItem({ unitPrice: 500 }),
    ],
    modifiers: effects.map((effect) => effect.spec),
    taxPolicy: NO_TAX,
  });
  expectCharge(intent, {
    balance: 0,
    effects,
    subtotal,
    units: [[first, first], [second], [first]],
  });

  for (const [reservationAmount, deposit] of [
    ["0", 0],
    ["1.01", 101],
    ["1x", 400],
    ["10%", Number((BigInt(subtotal) + 5n) / 10n)],
    ["101%", subtotal],
  ] as const) {
    const shares = exactShares([first, first, second, first], deposit);
    expectCharge(
      { ...intent, reservationAmount },
      {
        balance: subtotal - deposit,
        effects,
        subtotal,
        units: [shares.slice(0, 2), [shares[2]!], [shares[3]!]],
      },
    );
  }
};

describe("checkout composition", () => {
  testWithSetting(
    "keeps ticket prices, extras and deposits separate without an order fee",
    { booking_fee: "0", currency: "GBP" },
    () => {
      const single = [checkoutItem()];
      const pair = [checkoutItem({ quantity: 2 })];
      const mixed = [...pair, checkoutItem({ listingId: 2 })];
      const effect = (
        spec: Partial<ModifierSpec>,
        delta: number,
        basis = 2000,
      ): Effect => ({ basis, delta, spec: modifier(spec) });
      const discount = effect({ value: -200 }, -200);
      const check = (
        items: CheckoutIntent["items"],
        effects: Effect[],
        units: number[][],
        subtotal: number,
        balance = 0,
      ) => {
        const intent = checkoutIntent({
          items,
          modifiers: effects.map(({ spec }) => spec),
          ...(balance > 0 && { reservationAmount: "10%" }),
          taxPolicy: NO_TAX,
        });
        expectCharge(intent, { balance, effects, subtotal, units }, 0);
      };
      check(single, [], [[1000]], 1000);
      check(
        single,
        [effect({ kind: "percent", value: 0 }, 0, 1000)],
        [[1000]],
        1000,
      );
      check(
        [checkoutItem({ unitPrice: 500 })],
        [effect({ value: -1000 }, -500, 500)],
        [[0]],
        0,
      );
      check(pair, [effect({ value: 500 }, 500)], [[1000, 1000]], 2500);
      check(pair, [discount], [[900, 900]], 1800);
      check(
        pair,
        [discount, effect({ id: 2, value: -100 }, -100)],
        [[850, 850]],
        1700,
      );
      check(
        pair,
        [effect({ kind: "percent", value: -10 }, -200)],
        [[900, 900]],
        1800,
      );
      check(
        pair,
        [effect({ kind: "multiply", value: 0.8 }, -400)],
        [[800, 800]],
        1600,
      );
      check(
        pair,
        [effect({ quantity: 2, value: -200 }, -400)],
        [[800, 800]],
        1600,
      );
      check(pair, [], [[100, 100]], 2000, 1800);
      check(pair, [discount], [[90, 90]], 1800, 1620);
      check(
        mixed,
        [effect({ listingIds: [1], value: -100 }, -100)],
        [[950, 950], [1000]],
        2900,
      );
      check(
        mixed,
        [effect({ listingIds: [1], value: 300 }, 300)],
        [[1000, 1000], [1000]],
        3300,
      );
    },
  );

  testWithSetting(
    "discounts each eligible ticket, not another path with the same price",
    settings,
    () => {
      for (const price of [0, 1, 17, 171, 256]) {
        for (const quantity of [1, 2, 3]) {
          for (const amount of [1, 511, 512, 513, 1023, 1024, 1025]) {
            expectScopedDiscount(price, quantity, amount, 1);
            expectScopedDiscount(price, quantity, amount, 2);
          }
        }
      }
    },
  );

  for (const length of range(0, steps.length + 1)) {
    testWithSetting(
      `uses original prices for the first ${length} rules and the final subtotal for the fee and deposit`,
      settings,
      () => expectComposition(length),
    );
  }
});
