import { once } from "#fp";
import {
  controlEvidence,
  type ModelControl,
  type ModelDeclaration,
  type VerificationModule,
} from "#scripts/verify-models/spec.ts";
import type { ModelDataSource } from "./data.ts";
import { faultPlan, type ModelText, readModel } from "./language.ts";
import { bindNotificationFlagLease } from "./notification-flag-lease-language.ts";
import { sealedOrderLanguage } from "./sealed-order-language.ts";
import { subscriptionLanguage } from "./subscriptions/lifecycle-language.ts";
import { bindTwoWorkers } from "./two-workers-language.ts";

/* jscpd:ignore-start -- static data, not code */
const emission = [
  "scripts/verify-models/language.ts",
  "scripts/verify-models/data.ts",
  "scripts/verify-models/emission.ts",
];
const finite = [...emission, "scripts/verify-models/finite.ts"];
const symbolic = [
  ...emission,
  "verification/ModelRules.tla",
  "scripts/verify-models/symbolic.ts",
  "scripts/verify-models/subscriptions/environment.ts",
];
const sealedOrder = {
  context: [
    ...symbolic,
    "scripts/verify-models/sealed-order-language.ts",
    "scripts/verify-models/sealed-order-reply-language.ts",
    "scripts/verify-models/sealed-order-outcomes.ts",
    "scripts/verify-models/sealed-order-rules.ts",
    "scripts/verify-models/sealed-order.ts",
    "scripts/verify-models/sealed-order-deliveries.ts",
    "scripts/verify-models/sealed-order-observed.ts",
    "scripts/verify-models/sealed-order-receipts.ts",
    "scripts/verify-models/sealed-order-replay.ts",
    "src/shared/accounting/mappers.ts",
    "src/shared/accounting/store.ts",
    "src/shared/db/listings/records.ts",
    "src/shared/provider-refunds.ts",
    "src/shared/session-ledger.ts",
    "scripts/verify-models/subscriptions/cancellation-checkout-fixture.ts",
    "src/features/api/payment-callback.ts",
    "src/features/api/payment-processing/classify.ts",
    "src/features/api/payment-processing/index.ts",
    "src/features/api/payment-processing/lost-order.ts",
    "src/features/api/payment-processing/missing-order.ts",
    "src/features/api/payment-processing/placeholder-resume.ts",
    "src/features/api/payment-processing/refunds.ts",
    "src/features/api/payment-processing/rejected-target.ts",
    "src/features/api/payment-processing/session-standing.ts",
    "src/features/api/payment-processing/settled-order.ts",
    "src/shared/db/attendees/delete.ts",
    "src/shared/db/checkout-bundles.ts",
    "src/shared/db/listings/delete.ts",
    "src/shared/db/payment-anchor/attendee.ts",
    "src/shared/db/processed-payments.ts",
    "src/shared/db/prune.ts",
    "src/shared/limits.ts",
    "src/shared/square/limits.ts",
  ],
  controls: [
    [
      "a booking made from a receipt",
      "step",
      "receiptBooksData",
      [
        [
          { bundle: "receipt", ledger: "unrecorded", row: "none" },
          { bookings: 1, safe: false },
        ],
      ],
    ],
    [
      "a lost-order alarm for a settled session",
      "step",
      "settledAlarmData",
      [
        [
          { bundle: "gone", ledger: "unrecorded", row: "failed" },
          { safe: false },
        ],
      ],
    ],
    [
      "a lost order that raises no alarm",
      "step",
      "missedAlarmData",
      [
        [
          { bundle: "gone", ledger: "unrecorded", row: "none" },
          { refunds: 0, safe: false },
        ],
      ],
    ],
    [
      "a refund of a lost order",
      "step",
      "lostOrderRefundData",
      [
        [
          { bundle: "gone", ledger: "unrecorded", row: "none" },
          { refunds: 1, safe: false },
        ],
      ],
    ],
    [
      "a refund of a settled session with no order",
      "step",
      "recordedOrderRefundData",
      [
        [
          { bundle: "gone", ledger: "booked", row: "none" },
          { refunds: 1, safe: false },
        ],
      ],
    ],
    [
      "an acknowledgement of a lost order with an alarm",
      "step",
      "lostOrderAckData",
      [
        [
          { bundle: "gone", ledger: "unrecorded", row: "none" },
          { refunds: 0, safe: false },
        ],
      ],
    ],
    [
      "cleanup at the Stripe retry deadline",
      "step",
      "earlyBundlePruneData",
      [[{ age: 345600000, provider: "stripe" }, { bundle: "gone" }]],
    ],
    [
      "cleanup at the failed payment cutoff",
      "step",
      "earlyFailurePruneData",
      [
        [
          { age: 7776000000, provider: "stripe", row: "failed", safe: true },
          { row: "none", safe: false },
        ],
      ],
    ],
    [
      "an acknowledgement of an unfinished refund",
      "step",
      "pendingRefundAckData",
      [
        [
          { bundle: "gone", row: "refund_pending" },
          { row: "refund_pending", safe: false },
        ],
      ],
    ],
    [
      "a rejected charge receipt beside a racing hold",
      "step",
      "racingRejectedReceiptData",
      [
        [
          { bundle: "order", row: "reserved" },
          { bundle: "receipt", row: "reserved" },
        ],
      ],
    ],
    [
      "a rejected charge receipt over a booked ticket",
      "initial",
      "bookedRejectedReceiptData",
      [[{ bundle: "order", row: "none", safe: false }]],
    ],
    [
      "a payment in another group on receipt replay",
      "step",
      "strayPaymentData",
      [
        [
          { bundle: "receipt", ledger: "booked", row: "finalized" },
          { bookings: 1, ledger: "booked", row: "finalized", safe: false },
        ],
      ],
    ],
    [
      "a duplicate ticket after row loss",
      "step",
      "duplicateTicketData",
      [
        [
          { bundle: "order", ledger: "booked", row: "none" },
          { bookings: 2, safe: false },
        ],
      ],
    ],
    [
      "a refund of a live ticket after row loss",
      "step",
      "liveRefundData",
      [
        [
          { bundle: "order", ledger: "booked", row: "none" },
          { refunds: 1, safe: false },
        ],
      ],
    ],
    [
      "a missing replay edge",
      "initial",
      "missingReplayData",
      [[{ bundle: "order", row: "none", safe: false }]],
    ],
  ],
  data: "sealedOrderModelData",
  module: "SealedOrder",
} as const;
const twoWorkers = {
  context: [
    ...finite,
    "scripts/verify-models/two-workers-language.ts",
    "scripts/verify-models/two-workers.ts",
    "src/shared/db/payment-claim/take.ts",
    "src/shared/payment/claim.ts",
    "src/shared/payment/row-transitions.ts",
  ],
  controls: [
    [
      "a stale run releasing a replacement claim",
      "step",
      "corruptSettleData",
      [
        [
          { owner: "w1", w2: "replaced" },
          { owner: "none", w1: "active", w2: "done" },
        ],
        [
          { owner: "w2", w1: "replaced" },
          { owner: "none", w1: "done", w2: "active" },
        ],
      ],
    ],
    [
      "a run taking a live claim",
      "step",
      "earlyExpiryData",
      [
        [
          { expired: false, owner: "w1" },
          { owner: "w2", w1: "active", w2: "active" },
        ],
        [
          { expired: false, owner: "w2" },
          { owner: "w1", w1: "active", w2: "active" },
        ],
      ],
    ],
  ],
  data: "twoWorkersModelData",
  module: "TwoWorkers",
} as const;
const notificationFlagLease = {
  context: [
    ...finite,
    "scripts/verify-models/notification-flag-lease-language.ts",
    "scripts/verify-models/notification-flag-lease.ts",
    "scripts/verify-models/subscriptions/environment.ts",
    "src/shared/attendees/notification-flags.ts",
    "src/shared/db/attendees/notification-flags.ts",
  ],
  controls: [
    [
      "a claim without capture",
      "step",
      "corruptClaimWithoutCaptureData",
      [[{ email: 2 }, { email: 0, emailLease: "none" }]],
    ],
    [
      "an invented restore colour",
      "step",
      "corruptRestoreColourData",
      [[{ email: 0 }, { email: 1, emailLease: "none" }]],
    ],
  ],
  data: "notificationFlagLeaseModelData",
  module: "NotificationFlagLease",
} as const;
const lifecycle = {
  context: [
    ...symbolic,
    "scripts/verify-models/subscriptions/lifecycle-language.ts",
    "scripts/verify-models/subscriptions/lifecycle-rules.ts",
    "scripts/verify-models/subscriptions/lifecycle.ts",
    "scripts/verify-models/subscriptions/lifecycle-facts.ts",
    "scripts/verify-models/subscriptions/lifecycle-run.ts",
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
} as const;
/* jscpd:ignore-end */

const producers = {
  NotificationFlagLease: () =>
    import("#scripts/verify-models/notification-flag-lease.ts"),
  SealedOrder: () => import("#scripts/verify-models/sealed-order.ts"),
  SubscriptionLifecycle: () =>
    import("#scripts/verify-models/subscriptions/lifecycle.ts"),
  TwoWorkers: () => import("#scripts/verify-models/two-workers.ts"),
};

/** Metadata queries do not read English files. A job must bind before it can
 * load a producer or reuse a pass. */
export const modelFrom = <
  const Name extends string,
  const Module extends string,
>(
  load: () => Promise<Record<Name, ModelDataSource>>,
  declaration: ModelDeclaration<Name> & { readonly module: Module },
  bind: (text: ModelText) => unknown,
) => {
  const { module } = declaration;
  const lazy =
    (name: Name): ModelDataSource =>
    async () => {
      plan();
      return (await load())[name]();
    };
  const controls = declaration.controls.map(
    ([name, phase, data, witnesses]): ModelControl => ({
      ...controlEvidence({ name, phase, witnesses }),
      data: lazy(data),
    }),
  );
  const plan = once(() => {
    const text = readModel(module);
    bind(text);
    return { controls: faultPlan(text, controls), text };
  });
  return {
    context: [...declaration.context, `verification/${module}.model`],
    get controls() {
      return plan().controls;
    },
    data: lazy(declaration.data),
    kind: "model" as const,
    module,
    get text() {
      return plan().text;
    },
  };
};

/** A single declaration supplies source context, observations and fault controls. */
export const VERIFICATION_MODULES = [
  { context: [], kind: "helper", module: "ModelRules" },
  modelFrom(producers.SealedOrder, sealedOrder, sealedOrderLanguage),
  modelFrom(producers.TwoWorkers, twoWorkers, bindTwoWorkers),
  modelFrom(
    producers.NotificationFlagLease,
    notificationFlagLease,
    bindNotificationFlagLease,
  ),
  modelFrom(producers.SubscriptionLifecycle, lifecycle, subscriptionLanguage),
] as const satisfies readonly VerificationModule[];

/** A maintained source must declare its role before the tools can assess it. */
export const verificationModuleFor = (file: string): VerificationModule => {
  const declaration = VERIFICATION_MODULES.find(
    (entry) => file === `verification/${entry.module}.tla`,
  );
  if (declaration === undefined) {
    throw new Error(`The TLA source has no declaration: ${file}`);
  }
  return declaration;
};
