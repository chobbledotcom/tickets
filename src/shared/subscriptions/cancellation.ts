/** Stop subscription charges for an owner or a failed checkout. */

import type { LiveRow } from "#db/subscriptions.ts";
import type { ProviderUnavailableReason } from "#payment/provider-read.ts";
import { PaymentReconciliationError } from "#payment/reconciliation-error.ts";
import { isCancellable } from "#payment/subscription-machine-spec.ts";
import { stripeApi } from "#shared/stripe.ts";
import {
  SUBSCRIPTION_NODE_OF,
  type SubscriptionStart,
} from "#shared/subscriptions/plan.ts";
import {
  readForSubscription,
  recordObserved,
} from "#shared/subscriptions/record.ts";

const cancelOrRead = async (id: string, read = stripeApi.readSubscription) => {
  const cancellation = await stripeApi.cancelSubscription(id);
  const subscription =
    cancellation.status === "found" ? cancellation : await read(id);
  return { cancellation, subscription };
};

/** A refused cancel can mean that another caller ended it. Keep the original
 * status so the scheduled check still records paid invoices. */
export const endFailedCheckoutSubscription = async (
  start: SubscriptionStart | undefined,
): Promise<void> => {
  if (start === undefined || SUBSCRIPTION_NODE_OF[start.status] === "ended") {
    return;
  }
  const { subscription } = await cancelOrRead(start.id);
  if (
    subscription.status !== "found" ||
    SUBSCRIPTION_NODE_OF[subscription.resource.status] !== "ended"
  ) {
    throw new PaymentReconciliationError(
      `Failed checkout subscription ${start.id} did not end: ${JSON.stringify(subscription)}`,
    );
  }
};

/** What an owner cancel did. `behind` means that Stripe ended the subscription
 * and the row does not hold the end yet. `ended` means that the row already
 * holds an end, so no request went to Stripe. */
export type OwnerCancel =
  | { outcome: "cancelled" | "behind" | "ended" }
  | {
      outcome: "not_cancelled";
      reason: ProviderUnavailableReason | "refused";
    };

/** Cancel at once and record the last paid renewals. A refused cancel reads
 * the current status so concurrent callers get the same result. */
export const cancelOwnerSubscription = async (
  row: LiveRow,
): Promise<OwnerCancel> => {
  if (!isCancellable(row.subscriptionStatus)) return { outcome: "ended" };
  const { cancellation, subscription } = await cancelOrRead(
    row.subscriptionId,
    () => readForSubscription(row, stripeApi.readSubscription),
  );
  if (subscription.status !== "found") {
    return {
      outcome: "not_cancelled",
      reason:
        subscription.status === "unavailable" ? subscription.reason : "refused",
    };
  }
  const observed = subscription.resource.status;
  const recorded = await recordObserved(row, observed);
  if (SUBSCRIPTION_NODE_OF[observed] !== "ended") {
    return {
      outcome: "not_cancelled",
      reason:
        cancellation.status === "unavailable" ? cancellation.reason : "refused",
    };
  }
  return { outcome: recorded === "recorded" ? "cancelled" : "behind" };
};
