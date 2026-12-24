import { requiredMapValue } from "#fp";
import { modelRules } from "#scripts/model-guides/guides/model-rules.ts";
import { notificationFlagLease } from "#scripts/model-guides/guides/notification-flag-lease.ts";
import { sealedOrder } from "#scripts/model-guides/guides/sealed-order.ts";
import { subscriptionLifecycle } from "#scripts/model-guides/guides/subscription-lifecycle.ts";
import { twoWorkers } from "#scripts/model-guides/guides/two-workers.ts";
import type { GuideStory, ModelGuide } from "#scripts/model-guides/types.ts";
import { MODEL_BY_NAME } from "#scripts/verify-models/registry.ts";

const walkthrough = (story: GuideStory): ModelGuide => ({
  ...story,
  get specification() {
    return requiredMapValue(MODEL_BY_NAME, story.module).text;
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
