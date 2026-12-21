import { modelFrom } from "#scripts/verify-models/spec.ts";

/* jscpd:ignore-start -- static data, not code */
const lifecycle = {
  context: [
    "verification/ModelRules.tla",
    "scripts/verify-models/symbolic.ts",
    "scripts/verify-models/subscriptions/lifecycle-rules.ts",
    "scripts/verify-models/subscriptions/environment.ts",
    "scripts/verify-models/subscriptions/lifecycle.ts",
    "scripts/verify-models/subscriptions/lifecycle-facts.ts",
    "scripts/verify-models/subscriptions/lifecycle-run.ts",
    "scripts/verify-models/data.ts",
    "src/shared/subscriptions/status-check.ts",
    "src/shared/subscriptions/cancellation.ts",
    "src/shared/subscriptions/record.ts",
    "src/shared/subscriptions/plan.ts",
    "src/shared/db/subscriptions.ts",
    "src/shared/payment/subscription-machine-spec.ts",
    "src/features/admin/subscriptions.ts",
  ],
  controls: [
    ["cancelled answer without an end", "step", "lostCancelWrite"],
    ["end before the last renewal", "step", "lostRenewal"],
    ["ended row opened again", "step", "reopened"],
    ["local end before the Stripe end", "step", "prematureEnd"],
    ["missing lifecycle move", "initial", "missingMove"],
    ["renewal recorded twice", "step", "duplicateRenewal"],
    ["invoice refusal changed the row", "step", "refusedChange"],
  ],
  data: "modelData",
  module: "SubscriptionLifecycle",
} as const;
/* jscpd:ignore-end */

export const SUBSCRIPTION_MODULES = [
  modelFrom(() => import("./lifecycle.ts"), lifecycle),
] as const;
