import { notificationFlagLease } from "#scripts/model-guides/guides/notification-flag-lease.ts";
import { modelRules } from "#scripts/model-guides/guides/rules.ts";
import { sealedOrder } from "#scripts/model-guides/guides/sealed-order.ts";
import { subscriptionLifecycle } from "#scripts/model-guides/guides/subscriptions-lifecycle.ts";
import { twoWorkers } from "#scripts/model-guides/guides/two-workers.ts";
import type { ModelGuide } from "#scripts/model-guides/types.ts";

export const GUIDES: readonly ModelGuide[] = [
  modelRules,
  notificationFlagLease,
  sealedOrder,
  subscriptionLifecycle,
  twoWorkers,
];
