import {
  modelFrom,
  type VerificationModule,
} from "#scripts/verify-models/spec.ts";
import { SUBSCRIPTION_MODULES } from "#scripts/verify-models/subscriptions/registry.ts";

/* jscpd:ignore-start -- static data, not code */
const sealedOrder = {
  context: [
    "verification/ModelRules.tla",
    "scripts/verify-models/data.ts",
    "scripts/verify-models/symbolic.ts",
    "scripts/verify-models/sealed-order-rules.ts",
    "scripts/verify-models/sealed-order.ts",
    "scripts/verify-models/sealed-order-deliveries.ts",
    "scripts/verify-models/sealed-order-observed.ts",
    "scripts/verify-models/sealed-order-receipts.ts",
    "scripts/verify-models/sealed-order-replay.ts",
    "src/shared/accounting/mappers.ts",
    "src/shared/db/listings/records.ts",
    "src/shared/provider-refunds.ts",
    "src/shared/session-ledger.ts",
    "scripts/verify-models/subscriptions/cancellation-checkout-fixture.ts",
    "scripts/verify-models/subscriptions/environment.ts",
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
    "src/shared/db/processed-payments.ts",
    "src/shared/db/prune.ts",
    "src/shared/square/limits.ts",
  ],
  controls: [
    ["a booking made from a receipt", "step", "receiptBooksData"],
    ["a lost-order alarm for a settled session", "step", "settledAlarmData"],
    ["a lost order that raises no alarm", "step", "missedAlarmData"],
    ["a refund of a lost order", "step", "lostOrderRefundData"],
    [
      "a refund of a settled session with no order",
      "step",
      "recordedOrderRefundData",
    ],
    [
      "an acknowledgement of a lost order with an alarm",
      "step",
      "lostOrderAckData",
    ],
    ["cleanup at the Stripe retry deadline", "step", "earlyBundlePruneData"],
    [
      "an acknowledgement of an unfinished refund",
      "step",
      "pendingRefundAckData",
    ],
    [
      "a rejected charge receipt beside a racing hold",
      "step",
      "racingRejectedReceiptData",
    ],
    ["a duplicate ticket after row loss", "step", "duplicateTicketData"],
    ["a refund of a live ticket after row loss", "step", "liveRefundData"],
    ["a missing replay edge", "initial", "missingReplayData"],
  ],
  data: "sealedOrderModelData",
  module: "SealedOrder",
} as const;
const twoWorkers = {
  context: [
    "scripts/verify-models/finite.ts",
    "scripts/verify-models/symbolic.ts",
    "scripts/verify-models/two-workers.ts",
    "src/shared/db/payment-claim/take.ts",
    "src/shared/payment/claim.ts",
    "src/shared/payment/row-transitions.ts",
  ],
  controls: [
    [
      "a stale worker releasing a replacement claim",
      "step",
      "corruptSettleData",
    ],
    ["a worker taking a live claim", "step", "earlyExpiryData"],
  ],
  data: "twoWorkersModelData",
  module: "TwoWorkers",
} as const;
const notificationFlagLease = {
  context: [
    "scripts/verify-models/finite.ts",
    "scripts/verify-models/symbolic.ts",
    "scripts/verify-models/notification-flag-lease.ts",
    "scripts/verify-models/subscriptions/environment.ts",
    "src/shared/attendees/notification-flags.ts",
    "src/shared/db/attendees/notification-flags.ts",
  ],
  controls: [
    ["a claim without capture", "step", "corruptClaimWithoutCaptureData"],
    ["an invented restore colour", "step", "corruptRestoreColourData"],
  ],
  data: "notificationFlagLeaseModelData",
  module: "NotificationFlagLease",
} as const;
/* jscpd:ignore-end */

/** A single declaration supplies source context, observations and fault controls. */
export const VERIFICATION_MODULES = [
  { context: [], kind: "helper", module: "ModelRules" },
  modelFrom(
    () => import("#scripts/verify-models/sealed-order.ts"),
    sealedOrder,
  ),
  modelFrom(() => import("#scripts/verify-models/two-workers.ts"), twoWorkers),
  modelFrom(
    () => import("#scripts/verify-models/notification-flag-lease.ts"),
    notificationFlagLease,
  ),
  ...SUBSCRIPTION_MODULES,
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
