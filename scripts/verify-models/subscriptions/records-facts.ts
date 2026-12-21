import type { SubscriptionStatus } from "#shared/subscriptions/plan.ts";

/** Copy stored plan columns without validation or repair. */
export const recordPlanObservation = (row: {
  recurringInterval: string;
  recurringPrice: number;
  recurringTax: number;
  subscriptionId: string;
}) => ({
  interval: row.recurringInterval,
  price: row.recurringPrice,
  subscription: row.subscriptionId,
  tax: row.recurringTax,
});

/** Independent business classification, exhaustive over the provider's union. */
export const liveStatus = {
  active: true,
  canceled: false,
  incomplete: true,
  incomplete_expired: false,
  past_due: true,
  paused: true,
  trialing: true,
  unpaid: true,
} as const satisfies Record<SubscriptionStatus, boolean>;
