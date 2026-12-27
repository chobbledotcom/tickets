import type { ModelDeclaration } from "#scripts/verify-models/spec.ts";

/* jscpd:ignore-start -- static data, not code */
const checks = [
  [true, "pass"],
  [false, "fail"],
] as const;

const statuses = [
  ["active", "active"],
  ["canceled", "cancelled"],
  ["incomplete", "incomplete"],
  ["incomplete_expired", "incomplete expired"],
  ["past_due", "past due"],
  ["paused", "paused"],
  ["trialing", "on trial"],
  ["unpaid", "unpaid"],
] as const;

export const subscriptionLifecycleDeclaration = {
  compiler: "symbolic",
  context: [
    "scripts/verify-models/models/subscription-lifecycle/language.ts",
    "scripts/verify-models/models/subscription-lifecycle/rules.ts",
    "scripts/verify-models/models/subscription-lifecycle/model.ts",
    "scripts/verify-models/models/subscription-lifecycle/facts.ts",
    "scripts/verify-models/models/subscription-lifecycle/run.ts",
    "src/features/subscriptions/status-check.ts",
    "src/features/subscriptions/cancellation.ts",
    "src/features/subscriptions/record.ts",
    "src/features/subscriptions/plan.ts",
    "src/features/subscriptions/db.ts",
    "src/shared/payment/subscription-machine-spec.ts",
    "src/features/subscriptions/admin-routes.ts",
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
      "duplicate lifecycle move",
      "initial",
      "duplicateMove",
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
  trace: {
    movesSafe: ["Subscription checks that the model records", checks],
    paid: ["Paid renewals at Stripe"],
    provider: ["Stripe status", statuses],
    recorded: ["Recorded renewals in the ledger"],
    stored: ["Booking status", statuses],
  },
} as const satisfies ModelDeclaration<
  | "modelData"
  | "lostCancelWrite"
  | "lostRenewal"
  | "reopened"
  | "prematureEnd"
  | "missingMove"
  | "duplicateMove"
  | "duplicateRenewal"
  | "refusedChange"
>;
/* jscpd:ignore-end */
