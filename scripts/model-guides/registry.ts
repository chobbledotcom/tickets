import { requiredMapValue } from "#fp";
import { notificationFlagLease } from "#scripts/model-guides/guides/notification-flag-lease.ts";
import { modelRules } from "#scripts/model-guides/guides/rules.ts";
import { sealedOrder } from "#scripts/model-guides/guides/sealed-order.ts";
import { subscriptionLifecycle } from "#scripts/model-guides/guides/subscriptions-lifecycle.ts";
import { twoWorkers } from "#scripts/model-guides/guides/two-workers.ts";
import type { GuideStory, ModelGuide } from "#scripts/model-guides/types.ts";
import { VERIFICATION_MODULES } from "#scripts/verify-models/registry.ts";

const specifications = new Map(
  VERIFICATION_MODULES.flatMap((entry) =>
    entry.kind === "model" ? [[entry.module, entry] as const] : [],
  ),
);

const walkthrough = (story: GuideStory): ModelGuide => ({
  ...story,
  get specification() {
    return requiredMapValue(specifications, story.module).text;
  },
});

export const GUIDES: readonly ModelGuide[] = [
  modelRules,
  ...[
    notificationFlagLease,
    sealedOrder,
    subscriptionLifecycle,
    twoWorkers,
  ].map(walkthrough),
];
