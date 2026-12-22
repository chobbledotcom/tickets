import { requiredMapValue } from "#fp";
import { notificationFlagLease } from "#scripts/model-guides/guides/notification-flag-lease.ts";
import { modelRules } from "#scripts/model-guides/guides/rules.ts";
import { sealedOrder } from "#scripts/model-guides/guides/sealed-order.ts";
import { subscriptionLifecycle } from "#scripts/model-guides/guides/subscriptions-lifecycle.ts";
import { twoWorkers } from "#scripts/model-guides/guides/two-workers.ts";
import type { ModelGuide } from "#scripts/model-guides/types.ts";
import { VERIFICATION_MODULES } from "#scripts/verify-models/registry.ts";
import { ruleBlocks } from "./render.ts";

const specifications = new Map(
  VERIFICATION_MODULES.flatMap((entry) =>
    entry.kind === "model" ? [[entry.module, entry.text] as const] : [],
  ),
);

const walkthrough = (story: Omit<ModelGuide, "safety">): ModelGuide => {
  const specification = requiredMapValue(specifications, story.module);
  return {
    ...story,
    safety: ruleBlocks(specification, "Invariant").join("\n"),
    specification,
  };
};

export const GUIDES: readonly ModelGuide[] = [
  modelRules,
  ...[
    notificationFlagLease,
    sealedOrder,
    subscriptionLifecycle,
    twoWorkers,
  ].map(walkthrough),
];
