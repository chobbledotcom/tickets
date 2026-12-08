/**
 * Turn validated items into a checkout intent, re-price it, and decide whether a
 * trusted session's *current* prices still match what was charged. This is the
 * last gate before a signed order is honoured. A mismatch here (a listing,
 * modifier, or answer price edited between checkout and now) yields a
 * {@link PlaceholderRefund}. The booking is then stored and refunded rather
 * than completed.
 */

import { sumByKey, sumOf } from "#fp";
import {
  type PlaceholderRefund,
  placeholderRefund,
} from "#payment/placeholder-refund.ts";
import type { ValidatedItem } from "#routes/api/payment-processing/package-pricing.ts";
import { calculateBookingFee } from "#shared/booking-fee.ts";
import type { BookingIntent } from "#shared/booking-intent.ts";
import type { PricedOrder } from "#shared/checkout-pricing.ts";
import { pickContactInfo } from "#shared/contact-info.ts";
import {
  type CheckoutIntent,
  type CheckoutItem,
  checkoutItem,
  type ModifierSpec,
} from "#shared/payments.ts";
import { requireValue } from "#shared/required-value.ts";
import { NO_TAX } from "#shared/tax/types.ts";
import type { ListingWithCount } from "#types";

/** Check if the amount charged matches the current listing price (including booking fee).
 * For pay-more listings, the amount must be >= the expected minimum price and <= the max cap.
 * `quantity` scales maxPrice so purchases are validated against the correct total cap. */
const hasPriceMismatch = (
  amountTotal: number,
  expectedPrice: number,
  listing: Pick<ListingWithCount, "canPayMore" | "maxPrice">,
  bookingFeePercent: number,
  quantity: number,
): boolean => {
  if (listing.canPayMore) {
    const minWithFee =
      expectedPrice + calculateBookingFee(expectedPrice, bookingFeePercent);
    const maxTicketTotal = listing.maxPrice * quantity;
    const maxWithFee =
      maxTicketTotal + calculateBookingFee(maxTicketTotal, bookingFeePercent);
    return amountTotal < minWithFee || amountTotal > maxWithFee;
  }
  const expectedWithFee =
    expectedPrice + calculateBookingFee(expectedPrice, bookingFeePercent);
  return amountTotal !== expectedWithFee;
};

export const checkoutIntentForSession = (
  intent: BookingIntent,
  validatedItems: ValidatedItem[],
  modifierSpecs: ModifierSpec[],
): CheckoutIntent => ({
  ...pickContactInfo(intent),
  date: intent.date,
  items: validatedItems.map((v) => ({
    // The signed name conceals a hidden package's member. The listing facts
    // beneath it resolve what one unit buys.
    ...checkoutItem(
      { ...v.listing, name: v.name },
      v.item.q,
      // A zero-quantity line charges nothing, so its per-unit price stays 0
      // rather than dividing the line total by zero.
      v.item.q === 0 ? 0 : v.item.p / v.item.q,
      // A session that renews a site prices its lines by months per unit.
      { renewal: intent.siteTokenIndex !== undefined },
    ),
    ...(v.item.k === "p" ? { packageGroupId: v.item.r } : {}),
  })),
  modifiers: modifierSpecs,
  taxPolicy: intent.taxPolicy ?? NO_TAX,
  ...(intent.dayCount ? { dayCount: intent.dayCount } : {}),
  ...(intent.reservationAmount
    ? { reservationAmount: intent.reservationAmount }
    : {}),
});

export const orderLineTotal = (order: PricedOrder): number =>
  sumOf(
    (line: PricedOrder["lines"][number]) =>
      line.chargedUnitAmount * line.quantity,
  )(order.lines);

/** Each intent item's charged total, keyed by the item OBJECT (a listing
 * booked through two paths is two items, each with its own amount). */
export const paidByItem = (order: PricedOrder): Map<CheckoutItem, number> =>
  sumByKey(
    (line: PricedOrder["lines"][number]) => line.item,
    (line) => line.chargedUnitAmount * line.quantity,
  )(order.lines);

/**
 * Computed WITHOUT refunding, so the booking is stored first and the refund
 * happens together with the ledger reversal and note.
 *
 * The proof already pins every pricing input, and the charge equals `agreed`.
 * The only thing that can still differ is the *current* database price,
 * edited between checkout and now. Pricing-code divergence on identical
 * inputs is caught at dev time by the property-based consistency test, so
 * this path refunds without paging.
 */
export const paidPricingRefund = (
  validatedItems: ValidatedItem[],
  pricedOrder: PricedOrder,
  agreed: number,
): PlaceholderRefund | null => {
  // Fail closed first: a `null` expected price means a package line is no longer
  // a valid member (package deleted/unflagged or the listing removed). This is
  // checked for every item regardless of price, so even a free package member
  // refunds rather than completing.
  for (const { listing, expectedPrice } of validatedItems) {
    if (expectedPrice === null) {
      return placeholderRefund("price_changed")(
        `Package member listing ${listing.id} is no longer part of its package`,
      );
    }
  }
  // Per-item prices are ticket-only (no fee), so validate without booking fee.
  // EVERY item is checked, not just the ones signed paid. A package override
  // (or base price) raised from 0 to positive while an add-on/modifier kept
  // the order paid otherwise slips through. `pricedOrder` is re-derived from
  // the signed zero unit prices, so the total still matches `agreed`. Only
  // this comparison against the freshly loaded `expectedPrice` sees the drift.
  // A genuinely free line (signed 0, still 0) costs nothing here: it never
  // mismatches. expectedPrice is non-null by the fail-closed loop above.
  for (const { item, listing, expectedPrice } of validatedItems) {
    const expected = requireValue(
      expectedPrice,
      `Missing expected price for listing ${listing.id}`,
    );
    if (hasPriceMismatch(item.p, expected, listing, 0, item.q)) {
      return placeholderRefund("price_changed")(
        `Per-item price mismatch for listing ${listing.id}: metadata p=${item.p} but expected ${expected} (can_pay_more=${listing.canPayMore})`,
      );
    }
  }
  if (pricedOrder.total !== agreed) {
    return placeholderRefund("price_changed")(
      `Re-derived total ${pricedOrder.total} differs from signed total ${agreed}`,
    );
  }
  return null;
};
