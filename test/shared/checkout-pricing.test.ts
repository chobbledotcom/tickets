import { expect } from "@std/expect";
import { describe } from "@std/testing/bdd";
import {
  priceCheckout,
  ticketPaymentBreakdown,
} from "#shared/checkout-pricing.ts";
import { checkoutIntent, checkoutItem } from "#test-utils/checkout-items.ts";
import { testWithSetting } from "#test-utils/settings.ts";
import { modifier } from "./checkout-pricing/fixtures.ts";

describe("priceCheckout", () => {
  testWithSetting(
    "prices ticket lines at the full unit price",
    { booking_fee: "0" },
    () => {
      const order = priceCheckout(
        checkoutIntent({ items: [checkoutItem({ quantity: 2 })] }),
      );
      expect(order.lines).toHaveLength(1);
      expect(order.lines[0]!.chargedUnitAmount).toBe(1000);
      expect(order.extras).toEqual([]);
      expect(order.total).toBe(2000);
    },
  );

  testWithSetting(
    "charges the per-unit deposit for a reservation",
    { booking_fee: "0" },
    () => {
      // 10% of a £10 ticket = £1 charged per unit; total is the deposit only.
      const order = priceCheckout(
        checkoutIntent({
          items: [checkoutItem({ quantity: 2 })],
          reservationAmount: "10%",
        }),
      );
      expect(order.lines[0]!.chargedUnitAmount).toBe(100);
      expect(order.total).toBe(200);
    },
  );

  testWithSetting(
    "splits flat reservation lines so 10 across 3 tickets charges exactly 1000",
    { booking_fee: "0", currency: "GBP" },
    () => {
      const order = priceCheckout(
        checkoutIntent({
          items: [checkoutItem({ quantity: 3 })],
          reservationAmount: "10",
        }),
      );
      expect(order.lines).toEqual([
        {
          chargedUnitAmount: 334,
          item: checkoutItem({ quantity: 3 }),
          quantity: 1,
        },
        {
          chargedUnitAmount: 333,
          item: checkoutItem({ quantity: 3 }),
          quantity: 2,
        },
      ]);
      expect(order.total).toBe(1000);
    },
  );

  testWithSetting(
    "splits flat reservation lines so 10.01 across 3 tickets charges exactly 1001",
    { booking_fee: "0", currency: "GBP" },
    () => {
      const order = priceCheckout(
        checkoutIntent({
          items: [checkoutItem({ quantity: 3 })],
          reservationAmount: "10.01",
        }),
      );
      expect(order.lines).toEqual([
        {
          chargedUnitAmount: 334,
          item: checkoutItem({ quantity: 3 }),
          quantity: 2,
        },
        {
          chargedUnitAmount: 333,
          item: checkoutItem({ quantity: 3 }),
          quantity: 1,
        },
      ]);
      expect(order.total).toBe(1001);
    },
  );

  testWithSetting(
    "clamps an oversized flat reservation deposit to the full order total",
    { booking_fee: "0", currency: "GBP" },
    () => {
      const order = priceCheckout(
        checkoutIntent({
          items: [checkoutItem({ quantity: 2, unitPrice: 300 })],
          reservationAmount: "100",
        }),
      );
      expect(order.lines).toEqual([
        {
          chargedUnitAmount: 300,
          item: checkoutItem({ quantity: 2, unitPrice: 300 }),
          quantity: 2,
        },
      ]);
      expect(order.total).toBe(600);
    },
  );

  testWithSetting(
    "allocates mixed flat reservation items exactly without exceeding line prices",
    { booking_fee: "0", currency: "GBP" },
    () => {
      const general = checkoutItem({
        listingId: 1,
        quantity: 2,
        unitPrice: 1000,
      });
      const vip = checkoutItem({
        listingId: 2,
        name: "VIP",
        quantity: 1,
        slug: "vip",
        unitPrice: 2500,
      });
      const cheap = checkoutItem({
        listingId: 3,
        name: "Cheap",
        quantity: 3,
        slug: "cheap",
        unitPrice: 500,
      });
      const order = priceCheckout(
        checkoutIntent({
          items: [general, vip, cheap],
          reservationAmount: "10",
        }),
      );
      expect(order.lines).toEqual([
        { chargedUnitAmount: 167, item: general, quantity: 2 },
        { chargedUnitAmount: 417, item: vip, quantity: 1 },
        { chargedUnitAmount: 83, item: cheap, quantity: 3 },
      ]);
      expect(order.total).toBe(1000);
      for (const line of order.lines) {
        expect(line.chargedUnitAmount).toBeLessThanOrEqual(line.item.unitPrice);
      }
    },
  );

  testWithSetting(
    "adds a booking-fee extra line on top of the ticket total",
    { booking_fee: "5" },
    () => {
      const order = priceCheckout(
        checkoutIntent({ items: [checkoutItem({ quantity: 2 })] }),
      );
      // 5% of the £20 subtotal = £1 fee, as a single extra line.
      expect(order.extras).toEqual([
        { amount: 100, key: "fee", name: "Order fee", quantity: 1 },
      ]);
      expect(order.total).toBe(2100);
    },
  );

  testWithSetting(
    "records the full applied amount for a quantity-based add-on",
    { booking_fee: "0" },
    () => {
      const order = priceCheckout(
        checkoutIntent({
          modifiers: [modifier({ kind: "fixed", quantity: 3, value: 500 })],
        }),
      );
      expect(order.extras).toEqual([
        { amount: 500, key: "mod:1", name: "Add-on", quantity: 3 },
      ]);
      expect(order.modifierApplications).toEqual([
        {
          amountApplied: 1500,
          delta: 1500,
          modifierId: 1,
          name: "Add-on",
          quantity: 3,
        },
      ]);
      expect(order.total).toBe(2500);
    },
  );

  testWithSetting(
    "omits the fee extra when the booking fee is zero",
    { booking_fee: "0" },
    () => {
      const order = priceCheckout(checkoutIntent());
      expect(order.extras).toEqual([]);
      expect(order.total).toBe(1000);
    },
  );

  testWithSetting(
    "charges the fee on the feeSubtotal override, not the deposit",
    { booking_fee: "5" },
    () => {
      // A reservation pays a deposit but the fee is charged on the full order
      // (feeSubtotal override), so the fee line stays at 5% of £20 = £1.
      const order = priceCheckout(
        checkoutIntent({
          feeSubtotal: 2000,
          items: [checkoutItem({ quantity: 2 })],
          reservationAmount: "10%",
        }),
      );
      expect(order.lines[0]!.chargedUnitAmount).toBe(100);
      expect(order.extras[0]!.amount).toBe(100);
      // Deposit (2 × £1) + fee (£1) = £3.
      expect(order.total).toBe(300);
    },
  );

  testWithSetting(
    "takes the percentage deposit from the feeSubtotal override, not the items",
    { booking_fee: "5" },
    () => {
      // feeSubtotal override (£50) differs from the item subtotal (2 × £10 =
      // £20), so a 10% deposit is 10% of £50 = £5 (£2.50/unit), not 10% of £20.
      // The ?:-branch must keep the override path; collapsing it to the
      // "unmodified" path would deposit 10% of the items instead.
      const order = priceCheckout(
        checkoutIntent({
          feeSubtotal: 5000,
          items: [checkoutItem({ quantity: 2 })],
          reservationAmount: "10%",
        }),
      );
      expect(order.lines[0]!.chargedUnitAmount).toBe(250);
      // Deposit (2 × £2.50 = £5) + fee (5% of £50 = £2.50) = £7.50.
      expect(order.total).toBe(750);
    },
  );

  testWithSetting(
    "charges the fee on the full reservation order when no override is present",
    { booking_fee: "5" },
    () => {
      const order = priceCheckout(
        checkoutIntent({
          items: [checkoutItem({ quantity: 3 })],
          reservationAmount: "10",
        }),
      );
      expect(order.extras).toEqual([
        { amount: 150, key: "fee", name: "Order fee", quantity: 1 },
      ]);
      expect(order.total).toBe(1150);
    },
  );

  testWithSetting(
    "sums charges across multiple ticket lines",
    { booking_fee: "0" },
    () => {
      const order = priceCheckout(
        checkoutIntent({
          items: [
            checkoutItem({ listingId: 1, quantity: 2, unitPrice: 1000 }),
            checkoutItem({
              listingId: 2,
              quantity: 1,
              slug: "vip",
              unitPrice: 2500,
            }),
          ],
        }),
      );
      expect(order.total).toBe(4500);
    },
  );

  testWithSetting(
    "adds an additive modifier as an extra line before the fee",
    { booking_fee: "10" },
    () => {
      const order = priceCheckout(
        checkoutIntent({
          items: [checkoutItem({ quantity: 2 })],
          modifiers: [modifier({ kind: "fixed", name: "Parking", value: 500 })],
        }),
      );
      // Tickets 2 × £10 = £20; +£5 parking; fee is 10% of (£20 + £5) = £2.50.
      expect(order.extras).toEqual([
        { amount: 500, key: "mod:1", name: "Parking", quantity: 1 },
        { amount: 250, key: "fee", name: "Order fee", quantity: 1 },
      ]);
      expect(order.total).toBe(2750);
    },
  );

  testWithSetting(
    "applies a discount and charges the fee on the reduced subtotal",
    { booking_fee: "10" },
    () => {
      // £20 order, 10% discount → £18; fee is 10% of £18 = £1.80.
      const order = priceCheckout(
        checkoutIntent({
          items: [checkoutItem({ quantity: 2 })],
          modifiers: [modifier({ kind: "percent", value: -10 })],
        }),
      );
      expect(order.lines).toEqual([
        {
          chargedUnitAmount: 900,
          item: checkoutItem({ quantity: 2 }),
          quantity: 2,
        },
      ]);
      expect(order.extras).toEqual([
        { amount: 180, key: "fee", name: "Order fee", quantity: 1 },
      ]);
      expect(order.total).toBe(1980);
    },
  );

  testWithSetting(
    "keeps cart lines for the same listing separate when a discount splits a price",
    { booking_fee: "0" },
    () => {
      const first = checkoutItem({ quantity: 3 });
      const second = checkoutItem();
      const order = priceCheckout(
        checkoutIntent({
          items: [first, second],
          modifiers: [modifier({ kind: "fixed", value: -101 })],
        }),
      );
      expect(order.lines).toEqual([
        { chargedUnitAmount: 975, item: first, quantity: 2 },
        { chargedUnitAmount: 974, item: first, quantity: 1 },
        { chargedUnitAmount: 975, item: second, quantity: 1 },
      ]);
      expect(order.total).toBe(3899);
    },
  );

  testWithSetting(
    "computes reservation deposits and balances from modifier-adjusted ticket totals",
    { booking_fee: "10" },
    () => {
      const intent = checkoutIntent({
        modifiers: [modifier({ kind: "fixed", value: -500 })],
        reservationAmount: "10%",
      });
      const order = priceCheckout(intent);

      // £10 ticket - £5 discount = £5 final ticket total. The reservation
      // deposit is 10% of that adjusted total, and the booking fee is charged on
      // the same adjusted subtotal.
      expect(order.lines).toEqual([
        { chargedUnitAmount: 50, item: checkoutItem(), quantity: 1 },
      ]);
      expect(order.extras).toEqual([
        { amount: 50, key: "fee", name: "Order fee", quantity: 1 },
      ]);
      expect(order.total).toBe(100);

      const breakdown = ticketPaymentBreakdown(intent);
      expect(breakdown.paidByItem.size).toBe(1);
      expect(breakdown.paidByItem.get(intent.items[0]!)).toBe(50);
      expect(breakdown.remainingBalance).toBe(450);
    },
  );

  testWithSetting(
    "charges a reservation deposit against the modified full subtotal",
    { booking_fee: "10" },
    () => {
      const intent = checkoutIntent({
        modifiers: [modifier({ kind: "fixed", name: "Programme", value: 500 })],
        reservationAmount: "10%",
      });
      const order = priceCheckout(intent);
      // Full modified subtotal is £15.00; checkout charges a £1.50 deposit
      // plus a £1.50 booking fee, not the full £5.00 add-on.
      expect(order.lines).toEqual([
        { chargedUnitAmount: 150, item: checkoutItem(), quantity: 1 },
      ]);
      expect(order.extras).toEqual([
        { amount: 150, key: "fee", name: "Order fee", quantity: 1 },
      ]);
      expect(order.total).toBe(300);

      const breakdown = ticketPaymentBreakdown(intent);
      expect(breakdown.paidByItem.size).toBe(1);
      expect(breakdown.paidByItem.get(intent.items[0]!)).toBe(150);
      expect(breakdown.remainingBalance).toBe(1350);
    },
  );

  testWithSetting(
    "reduces a reservation deposit when a modifier discounts the full subtotal",
    { booking_fee: "0" },
    () => {
      const order = priceCheckout(
        checkoutIntent({
          modifiers: [modifier({ kind: "percent", value: -10 })],
          reservationAmount: "10%",
        }),
      );
      expect(order.lines).toEqual([
        { chargedUnitAmount: 90, item: checkoutItem(), quantity: 1 },
      ]);
      expect(order.total).toBe(90);
    },
  );

  testWithSetting(
    "allocates a modifier-funded reservation deposit for zero-price listings",
    { booking_fee: "0" },
    () => {
      const freeItem = checkoutItem({ unitPrice: 0 });
      const order = priceCheckout(
        checkoutIntent({
          items: [freeItem],
          modifiers: [
            modifier({ kind: "fixed", name: "Donation", value: 500 }),
          ],
          reservationAmount: "10%",
        }),
      );
      expect(order.lines).toEqual([
        { chargedUnitAmount: 50, item: freeItem, quantity: 1 },
      ]);
      expect(order.total).toBe(50);
    },
  );
});
