// effects: pure
/**
 * The one placement step that every booking surface runs, in one order:
 *
 * 1. Refuse an order that the subscription rules forbid.
 * 2. When payments are on and the order costs money, check the spots, then
 *    start a checkout.
 * 3. Otherwise, store the reservation with nothing taken now.
 *
 * Each surface supplies its own steps and maps every outcome kind to its own
 * response with one exhaustive table.
 */

import type { ChildAllocation } from "#db/attendee-types.ts";
import { subscriptionOrderError } from "#features/subscriptions/checkout-rules.ts";
import { isPaymentsEnabled, saleProviderOrNull } from "#shared/config.ts";
import type { CheckoutIntent } from "#shared/payments.ts";

export type PaidBookingMetadata = {
  allocations: ChildAllocation[];
  foldedListingCount: number;
  pageListingCount: number;
  thankYouUrl: string | null | undefined;
};

/** Add metadata needed after a paid booking returns from the provider. Child
 * allocations always travel with the payment. A single parent's redirect only
 * needs an explicit override when folding added a child listing. */
export const withPaidBookingMetadata = (
  intent: CheckoutIntent,
  {
    allocations,
    foldedListingCount,
    pageListingCount,
    thankYouUrl,
  }: PaidBookingMetadata,
): CheckoutIntent => ({
  ...intent,
  ...(thankYouUrl && foldedListingCount > pageListingCount
    ? { thankYouUrl }
    : {}),
  ...(allocations.length > 0 ? { allocations } : {}),
});

type Kinded = { kind: string };

/** The steps one surface supplies. Only the step that the order needs runs. */
export type OrderSteps<Started extends Kinded, Reserved extends Kinded> = {
  /** The order that the subscription rules judge. */
  intent: CheckoutIntent;
  total: number;
  /** True when every booked line still has spots. Runs before a checkout. */
  hasSpots: () => Promise<boolean>;
  startCheckout: () => Promise<Started>;
  /** Store the order and send its notices. */
  reserve: () => Promise<Reserved>;
};

/** How a placement ended: refused, sold out, or the outcome of the step that
 * ran. */
export type PlacedOrder<Started extends Kinded, Reserved extends Kinded> =
  | { kind: "refused"; error: string }
  | { kind: "sold_out" }
  | Started
  | Reserved;

/** Run the placement steps for one order. */
export const placeOrder = async <
  Started extends Kinded,
  Reserved extends Kinded,
>(
  steps: OrderSteps<Started, Reserved>,
): Promise<PlacedOrder<Started, Reserved>> => {
  const refusal = subscriptionOrderError(
    saleProviderOrNull(),
    steps.intent,
    steps.total,
  );
  if (refusal) return { error: refusal, kind: "refused" };
  if (!isPaymentsEnabled() || steps.total <= 0) return steps.reserve();
  if (!(await steps.hasSpots())) return { kind: "sold_out" };
  return steps.startCheckout();
};
