import type { ModelDeclaration } from "#scripts/verify-models/spec.ts";

/* jscpd:ignore-start -- static data, not code */
const checks = [
  [true, "pass"],
  [false, "fail"],
] as const;

export const sealedOrderDeclaration = {
  compiler: "symbolic",
  context: [
    "scripts/verify-models/models/sealed-order/language.ts",
    "scripts/verify-models/models/sealed-order/reply-language.ts",
    "scripts/verify-models/models/sealed-order/laws.ts",
    "scripts/verify-models/models/sealed-order/rules.ts",
    "scripts/verify-models/models/sealed-order/model.ts",
    "scripts/verify-models/models/sealed-order/deliveries.ts",
    "scripts/verify-models/models/sealed-order/checkout.ts",
    "scripts/verify-models/models/sealed-order/retention.ts",
    "scripts/verify-models/models/sealed-order/receipts.ts",
    "scripts/verify-models/models/sealed-order/refunds.ts",
    "scripts/verify-models/fixtures/checkout.ts",
    "src/shared/accounting/mappers.ts",
    "src/shared/accounting/store.ts",
    "src/shared/db/listings/records.ts",
    "src/shared/provider-refunds/index.ts",
    "src/shared/session/ledger.ts",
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
  data: "modelData",
  module: "SealedOrder",
  trace: {
    age: ["Age on the cleanup clock (milliseconds)"],
    bookings: ["Places ever granted"],
    bundle: [
      "Bundle",
      [
        ["order", "the order"],
        ["receipt", "a receipt"],
        ["gone", "a lost bundle"],
      ],
    ],
    ledger: [
      "Ledger",
      [
        ["unrecorded", "an empty ledger"],
        ["booked", "a live ticket"],
        ["orphaned", "an ownerless payment"],
      ],
    ],
    provider: [
      "Cleanup clock",
      [
        ["stripe", "Stripe"],
        ["square", "Square"],
      ],
    ],
    refunds: ["Refund requests"],
    row: [
      "Payment row",
      [
        ["none", "no row"],
        ["reserved", "a reservation"],
        ["finalized", "a final row"],
        ["failed", "a failed row"],
        ["refund_pending", "a refund claim"],
      ],
    ],
    safe: ["Order checks that the model records", checks],
  },
} as const satisfies ModelDeclaration<
  | "modelData"
  | "receiptBooksData"
  | "settledAlarmData"
  | "missedAlarmData"
  | "lostOrderRefundData"
  | "recordedOrderRefundData"
  | "lostOrderAckData"
  | "earlyBundlePruneData"
  | "earlyFailurePruneData"
  | "pendingRefundAckData"
  | "racingRejectedReceiptData"
  | "bookedRejectedReceiptData"
  | "strayPaymentData"
  | "duplicateTicketData"
  | "liveRefundData"
  | "missingReplayData"
>;
/* jscpd:ignore-end */
