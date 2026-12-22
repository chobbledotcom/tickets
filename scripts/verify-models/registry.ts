import { hiddenAnswersVerification } from "#scripts/verify-models/hidden-answers-registration.ts";
import type { corruptSplitData } from "#scripts/verify-models/largest-remainder-split.ts";
import { modalLifecycleVerification } from "#scripts/verify-models/modal-lifecycle-registration.ts";
import {
  type CheckPhase,
  dataFrom,
  type ModelControl,
  modelFrom,
  type VerificationModule,
} from "#scripts/verify-models/spec.ts";
import {
  stockAllocationVerification,
  stockKitReservationVerification,
} from "#scripts/verify-models/stock-allocation-registration.ts";
import { stockCatalogueVerification } from "#scripts/verify-models/stock-catalogue-registration.ts";
import { stockExtrasVerification } from "#scripts/verify-models/stock-extras-registration.ts";
import { stockItemVerification } from "#scripts/verify-models/stock-item-registration.ts";
import { stockKitVerification } from "#scripts/verify-models/stock-kit-registration.ts";
import { stockListingVerification } from "#scripts/verify-models/stock-listing-registration.ts";
import { stockLocationVerification } from "#scripts/verify-models/stock-location-registration.ts";
import { stockSupplyVerification } from "#scripts/verify-models/stock-supply-registration.ts";
import { SUBSCRIPTION_MODULES } from "#scripts/verify-models/subscriptions/registry.ts";

/* jscpd:ignore-start -- static data, not code */
const split = dataFrom(
  () => import("#scripts/verify-models/largest-remainder-split.ts"),
);
const composition = dataFrom(
  () => import("#scripts/verify-models/checkout-composition.ts"),
);
const compositionControls = dataFrom(
  () => import("#scripts/verify-models/composition-corruptions.ts"),
);
const payment = dataFrom(() => import("#scripts/verify-models/model.ts"));
const paymentControl = dataFrom(
  () => import("#scripts/verify-models/counterexample.ts"),
);

const splitControl = (
  corruption: Parameters<typeof corruptSplitData>[0],
  name: string,
  phase: CheckPhase,
): ModelControl => ({
  data: split((m) => () => m.corruptSplitData(corruption)),
  name,
  phase,
});

const MODAL_FOCUS_CONTEXT = [
  "verification/ModelRules.tla",
  "scripts/verify-models/modal-focus.ts",
  "scripts/verify-models/modal-lifecycle-matrix.ts",
  "src/ui/client/admin/modal-focus.ts",
  "src/ui/client/admin/modal-state.ts",
  "src/ui/client/admin/modal.ts",
] as const;
const MODAL_FOCUS_CONTROLS = [
  ["two windows that are both bright", "initial", "twoBrightFocusData"],
  [
    "a press on the page leaving the focus in the window",
    "step",
    "stuckFocusData",
  ],
] as const;
const SQUARE_LINK_END_CONTROLS = [
  ["a payable link without its handle", "step", "corruptSquareData"],
  ["lost answers before Square settlement", "step", "earlyAnswerPruneData"],
  [
    "answers kept after the Square retry deadline",
    "step",
    "lateAnswerPruneData",
  ],
  [
    "released text lost inside the retries after the link end",
    "step",
    "earlyTextPruneData",
  ],
  [
    "released text kept after its retries and payments retention",
    "step",
    "lateTextPruneData",
  ],
] as const;

/** The source inventory, review context, and checks share this declaration. */
export const VERIFICATION_MODULES = [
  { context: [], kind: "helper", module: "ModelRules" },
  modalLifecycleVerification,
  modelFrom(() => import("#scripts/verify-models/modal-focus.ts"), {
    context: MODAL_FOCUS_CONTEXT,
    controls: MODAL_FOCUS_CONTROLS,
    data: "modalFocusModelData",
    module: "ModalFocus",
  }),
  modelFrom(() => import("#scripts/verify-models/vat.ts"), {
    context: [
      "verification/ModelRules.tla",
      "scripts/verify-models/vat.ts",
      "src/shared/tax/assessment.ts",
      "src/shared/tax/machine-spec.ts",
      "src/shared/tax/transitions.ts",
    ],
    controls: [
      ["a changed historical assessment", "step", "corruptVatData"],
      ["a charge change on a refunded sale", "step", "corruptVatChargeData"],
    ],
    data: "vatModelData",
    module: "VatLedger",
  }),
  modelFrom(() => import("#scripts/verify-models/service-cost.ts"), {
    context: [
      "verification/ModelRules.tla",
      "scripts/verify-models/service-cost.ts",
      "src/shared/db/attendees/service-cost-machine-spec.ts",
      "src/shared/db/attendees/service-cost-rules.ts",
      "src/shared/db/attendees/service-cost-store.ts",
      "src/shared/db/attendees/service-cost-legs.ts",
      "src/shared/accounting/accounts.ts",
      "src/shared/accounting/signed-leg.ts",
    ],
    controls: [
      ["a short original charge", "initial", "shortOriginal"],
      ["a short correction", "step", "shortCorrection"],
      ["a correction on the edit date", "step", "lateCorrection"],
      ["a reversal on a different account", "step", "movedReversal"],
      ["a correction without a new revision", "step", "oldRevision"],
      ["an old form after the amount returns", "step", "staleCorrection"],
      ["a new charge after reversal", "step", "reopenedCost"],
      ["a replay after event deletion", "step", "deletedReplay"],
      ["the original amount after reversal", "step", "originalReplay"],
    ],
    data: "serviceCostData",
    module: "ServiceCostLifecycle",
  }),
  hiddenAnswersVerification,
  modelFrom(() => import("#scripts/verify-models/square.ts"), {
    context: [
      "verification/ModelRules.tla",
      "scripts/verify-models/square.ts",
      "scripts/verify-models/square-answers.ts",
      "src/shared/db/checkout-bundles.ts",
      "src/shared/db/checkout-pending-answers.ts",
      "src/shared/db/prune.ts",
      "src/shared/db/square-link-ends.ts",
      "src/shared/payment/square-link-end-machine-spec.ts",
      "src/shared/square/link-end.ts",
      "src/shared/square/link-expiry-run.ts",
    ],
    controls: SQUARE_LINK_END_CONTROLS,
    data: "squareModelData",
    module: "SquareLinkEnd",
  }),
  modelFrom(() => import("#scripts/verify-models/sumup.ts"), {
    context: [
      "verification/ModelRules.tla",
      "scripts/verify-models/sumup.ts",
      "src/shared/payment/sumup-recovery-machine-spec.ts",
    ],
    controls: [["lost checkout identity", "step", "corruptSumupData"]],
    data: "sumupModelData",
    module: "SumupRecovery",
  }),
  modelFrom(() => import("#scripts/verify-models/review.ts"), {
    context: [
      "verification/ModelRules.tla",
      "scripts/verify-models/review.ts",
      "src/shared/payment/review-machine-spec.ts",
    ],
    controls: [["changed review case identity", "step", "corruptReviewData"]],
    data: "reviewModelData",
    module: "PaymentReview",
  }),
  {
    context: [
      "scripts/verify-models/largest-remainder-split.ts",
      "src/shared/largest-remainder.ts",
      "src/shared/reservation-amount.ts",
    ],
    controls: [
      splitControl("cap guard", "an award past its cap", "step"),
      splitControl("unconserved accounting", "a stranded owed unit", "step"),
      splitControl(
        "negative accounting",
        "negative outstanding money",
        "initial",
      ),
    ],
    data: split((m) => m.largestRemainderSplitModelData),
    kind: "model",
    module: "LargestRemainderSplit",
  },
  {
    context: [
      "verification/ModelRules.tla",
      "scripts/verify-models/checkout-composition.ts",
      "scripts/verify-models/composition-corruptions.ts",
      "src/shared/checkout-pricing.ts",
      "src/shared/price-modifier.ts",
      "src/shared/booking-fee.ts",
    ],
    controls: [
      {
        data: compositionControls((m) => m.compoundingDiscountData),
        name: "a compounding modifier",
        phase: "step",
      },
      {
        data: compositionControls((m) => m.overshootDiscountData),
        name: "an overshooting discount",
        phase: "step",
      },
      {
        data: compositionControls((m) => m.staleFeeData),
        name: "a stale fee-basis fact",
        phase: "step",
      },
    ],
    data: composition((m) => m.checkoutCompositionModelData),
    kind: "model",
    module: "CheckoutComposition",
  },
  {
    context: [
      "verification/ModelRules.tla",
      "scripts/verify-models/model.ts",
      "scripts/verify-models/counterexample.ts",
      "src/shared/payment/refund-authority.ts",
    ],
    controls: [
      {
        data: paymentControl((m) => m.counterexampleData),
        name: "a corrupted refund edge",
        phase: "step",
      },
    ],
    data: payment((m) => async () => m.modelData(await m.paymentModel())),
    kind: "model",
    module: "JointState",
  },
  modelFrom(() => import("#scripts/verify-models/booking.ts"), {
    context: [
      "verification/ModelRules.tla",
      "scripts/verify-models/booking.ts",
      "src/shared/session-ledger.ts",
    ],
    controls: [
      ["a duplicate booking", "step", "duplicateBookingData"],
      ["a refund after temporary-row deletion", "step", "deletedRowRefundData"],
    ],
    data: "bookingReplayModelData",
    module: "BookingReplay",
  }),
  modelFrom(() => import("#scripts/verify-models/sealed-order.ts"), {
    context: [
      "verification/ModelRules.tla",
      "scripts/verify-models/sealed-order.ts",
      "scripts/verify-models/sealed-order-deliveries.ts",
      "scripts/verify-models/sealed-order-observed.ts",
      "scripts/verify-models/sealed-order-receipts.ts",
      "scripts/verify-models/subscriptions/cancellation-checkout-fixture.ts",
      "scripts/verify-models/subscriptions/environment.ts",
      "src/features/api/payment-callback.ts",
      "src/features/api/payment-processing/classify.ts",
      "src/features/api/payment-processing/index.ts",
      "src/features/api/payment-processing/lost-order.ts",
      "src/features/api/payment-processing/missing-order.ts",
      "src/features/api/payment-processing/placeholder-resume.ts",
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
    ],
    data: "sealedOrderModelData",
    module: "SealedOrder",
  }),
  modelFrom(() => import("#scripts/verify-models/two-workers.ts"), {
    context: [
      "scripts/verify-models/two-workers.ts",
      "src/shared/payment/claim.ts",
      "src/shared/payment/row-transitions.ts",
    ],
    controls: [
      [
        "a stale worker releasing a replacement claim",
        "initial",
        "corruptSettleData",
      ],
    ],
    data: "twoWorkersModelData",
    module: "TwoWorkers",
  }),
  modelFrom(() => import("#scripts/verify-models/notification-flag-lease.ts"), {
    context: [
      "verification/ModelRules.tla",
      "scripts/verify-models/notification-flag-lease.ts",
      "src/shared/attendees/notification-flags.ts",
      "src/shared/db/attendees/notification-flags.ts",
    ],
    controls: [
      ["a claim without capture", "step", "corruptClaimWithoutCaptureData"],
      ["an invented restore colour", "step", "corruptRestoreColourData"],
    ],
    data: "notificationFlagLeaseModelData",
    module: "NotificationFlagLease",
  }),
  modelFrom(() => import("#scripts/verify-models/door-scan.ts"), {
    context: [
      "verification/ModelRules.tla",
      "scripts/verify-models/door-scan.ts",
      "src/features/admin/scan-decision.ts",
    ],
    controls: [
      ["over-admission", "step", "corruptDoorScanData"],
      ["a place taken back", "step", "takeBackDoorScanData"],
      ["admission of a refunded row", "step", "refundedAdmissionDoorScanData"],
    ],
    data: "doorScanModelData",
    module: "DoorScan",
  }),
  modelFrom(() => import("#scripts/verify-models/shared-group-capacity.ts"), {
    context: [
      "scripts/verify-models/shared-group-capacity.ts",
      "src/shared/group-capacity.ts",
      "src/shared/booking/model.ts",
    ],
    controls: [
      ["group overfill", "initial", "overfillCapacityData"],
      ["a sold-out date-less pair", "initial", "dateLessSoldOutPairData"],
    ],
    data: "sharedGroupCapacityModelData",
    module: "SharedGroupCapacity",
  }),
  modelFrom(() => import("#scripts/verify-models/attendee-capacity.ts"), {
    context: [
      "scripts/verify-models/attendee-capacity.ts",
      "scripts/verify-models/attendee-capacity-facts.ts",
      "scripts/verify-models/attendee-capacity-seed.ts",
      "scripts/verify-models/attendee-capacity-service.ts",
      "scripts/verify-models/schema-client.ts",
      "scripts/verify-models/subscriptions/environment.ts",
      "src/shared/db/attendees/atomic-update.ts",
      "src/shared/db/attendees/create-batch.ts",
      "src/shared/db/attendees/pii-write.ts",
      "src/shared/db/attendees/servicing.ts",
      "src/shared/db/attendees/servicing-errors.ts",
      "src/shared/db/attendees/servicing-rules.ts",
      "src/shared/db/capacity.ts",
    ],
    controls: [
      ["an insert past capacity", "initial", "overfillInsertData"],
      ["a partial batch commit", "initial", "partialCommitData"],
      ["a customer ticket without a line", "initial", "emptyCustomerData"],
      ["a revision check outside the write batch", "step", "earlyGuardData"],
      ["a service edit without its date write", "step", "lostServiceDateData"],
      [
        "a capacity refusal that keeps an earlier insert",
        "initial",
        "lostRollbackData",
      ],
    ],
    data: "attendeeCapacityModelData",
    module: "AttendeeCapacity",
  }),
  modelFrom(() => import("#scripts/verify-models/refund-reversal.ts"), {
    context: [
      "verification/ModelRules.tla",
      "scripts/verify-models/refund-reversal.ts",
      "src/shared/refund-ledger/plan.ts",
      "src/shared/ledger/reverse.ts",
    ],
    controls: [
      ["an operator-money reversal", "step", "operatorMoneyReversalData"],
      ["a non-inverse refund leg", "step", "nonInverseLegData"],
      ["an unpaired refund leg", "step", "unpairedLegData"],
      ["a double refund record", "step", "doubleRecordData"],
    ],
    data: "refundReversalModelData",
    module: "RefundReversal",
  }),
  modelFrom(() => import("#scripts/verify-models/invoice-flow.ts"), {
    context: [
      "verification/ModelRules.tla",
      "scripts/verify-models/invoice-flow.ts",
      "scripts/verify-models/subscriptions/environment.ts",
      "src/shared/accounting/projection-sql.ts",
      "src/shared/db/invoices.ts",
      "src/shared/db/record-table.ts",
      "src/shared/db/migrations/schema/tables-invoices.ts",
    ],
    controls: [
      ["a second open invoice", "step", "secondOpenInvoiceData"],
      ["a reopened invoice", "step", "reopenedInvoiceData"],
      ["a stale invoice amount", "step", "staleInvoiceData"],
      ["a taken invoice number", "step", "takenInvoiceData"],
    ],
    data: "invoiceFlowModelData",
    module: "InvoiceFlow",
  }),
  { context: [], kind: "helper", module: "StockCommandRules" },
  { context: [], kind: "helper", module: "StockLinkRules" },
  stockCatalogueVerification,
  stockItemVerification,
  stockKitVerification,
  stockListingVerification,
  stockLocationVerification,
  stockExtrasVerification,
  stockAllocationVerification,
  stockKitReservationVerification,
  stockSupplyVerification,
  ...SUBSCRIPTION_MODULES,
] as const satisfies readonly VerificationModule[];
/* jscpd:ignore-end */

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
