import { modelFrom } from "#scripts/verify-models/spec.ts";

/* jscpd:ignore-start -- static data, not code */
const lifecycle = {
  context: [
    "verification/ModelRules.tla",
    "scripts/verify-models/symbolic.ts",
    "scripts/verify-models/emission.ts",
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
    [
      "cancelled answer without an end",
      "step",
      "lostCancelWrite",
      [
        [
          { paid: 0, provider: "active", stored: "active" },
          { movesSafe: false, provider: "canceled", stored: "active" },
        ],
      ],
    ],
    [
      "end before the last renewal",
      "step",
      "lostRenewal",
      [
        [
          { paid: 1, provider: "canceled", recorded: 0, stored: "active" },
          { movesSafe: false, recorded: 0, stored: "canceled" },
        ],
      ],
    ],
    [
      "ended row opened again",
      "step",
      "reopened",
      [
        [
          { paid: 0, stored: "canceled" },
          { movesSafe: false, stored: "active" },
        ],
      ],
    ],
    [
      "local end before the Stripe end",
      "step",
      "prematureEnd",
      [
        [
          { paid: 0, provider: "active", stored: "active" },
          { movesSafe: false, provider: "active", stored: "canceled" },
        ],
      ],
    ],
    [
      "missing lifecycle move",
      "initial",
      "missingMove",
      [[{ movesSafe: false, paid: 0, recorded: 0 }]],
    ],
    [
      "renewal recorded twice",
      "step",
      "duplicateRenewal",
      [
        [
          { paid: 1, provider: "active", recorded: 1, stored: "active" },
          { movesSafe: false, recorded: 2 },
        ],
      ],
    ],
    [
      "invoice refusal changed the row",
      "step",
      "refusedChange",
      [
        [
          { paid: 1, provider: "paused", recorded: 0, stored: "active" },
          { movesSafe: false, stored: "paused" },
        ],
      ],
    ],
  ],
  data: "modelData",
  module: "SubscriptionLifecycle",
} as const;
/* jscpd:ignore-end */

export const SUBSCRIPTION_MODULES = [
  modelFrom(() => import("./lifecycle.ts"), lifecycle),
] as const;
