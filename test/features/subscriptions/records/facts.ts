import type { SubscriptionStatus } from "#features/subscriptions/plan.ts";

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
