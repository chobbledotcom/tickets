import type { GuideStory } from "#scripts/model-guides/types.ts";

const PRODUCER = "scripts/verify-models/sealed-order.ts";
const RULES = "scripts/verify-models/sealed-order-rules.ts";
const OUTCOMES = "scripts/verify-models/sealed-order-outcomes.ts";
const DELIVERIES = "scripts/verify-models/sealed-order-deliveries.ts";
const PAYMENT = "src/features/api/payment-processing/index.ts";
const RECEIPT = "src/features/api/payment-processing/settled-order.ts";

/* jscpd:ignore-start -- static data, not code */
export const sealedOrder: GuideStory = {
  badOutcome:
    "The site sells a ticket for £6. The operator raises the price to £9. A second message refunds the £6 but leaves the ticket valid.",
  cast: [
    {
      meaning: "One checkout attempt for one place on one listing.",
      term: "session",
    },
    {
      meaning:
        "A provider message about the paid session. A replay is another delivery of the same payment.",
      term: "delivery",
    },
    {
      meaning:
        "The stored items and buyer details. After settlement a receipt replaces the order without the personal details.",
      term: "sealed order",
    },
    {
      meaning:
        "The temporary payment record. It can hold a reservation, a ticket owner or a refusal. A refusal can still need refund work.",
      term: "row",
    },
    {
      meaning:
        "The permanent money record. A leg is one entry. The session key identifies the entries for this sale.",
      term: "ledger",
    },
    {
      meaning:
        "This sale has a live ticket owner. A payment row that says finalized must name that owner.",
      term: "booked",
    },
    {
      meaning:
        "The ledger has entries but no live ticket. An attendee delete or a refund of a zero-place order can leave this state.",
      term: "orphaned",
    },
    {
      meaning:
        "The lost-order note for this session on the listing. The provider must retry.",
      term: "alarm",
    },
  ],
  claim:
    "A paid checkout grants at most one place. After the temporary row goes, a replay respects the original sale. A refund claim survives loss of the order in the selected retry sequence.",
  limits: [
    "The TypeScript rules join observations on one checkout. Time advances only to the ages that the producer tested.",
    "Both clocks use Stripe callback results and supplied provider answers. Only cleanup uses Square. The model excludes SumUp and the buyer's return page.",
    "The clock starts the unprotected refusal at checkout or link creation. It does not track the age of a later refusal separately.",
    "On the Square clock, a refusal can expire before the order. Without a receipt or ledger entry, the model permits a later sale. This is not a test of a Square callback.",
    "The model treats a pending refund as one state. Cleanup cannot erase it in one step. The database check follows the separate refund claim, not the lifetime of the callback row.",
    "The model assumes an atomic sale. It permits a gap before the receipt write but does not prove SQL race safety.",
    "Legacy row loss is an input. The cleanup test does not say that a live payment reference can expire.",
    "The rejection observations check receipt writes, not the refund decision. The refund sequence covers one deleted listing and one charge.",
    "If both temporary records go and no leg remains, a late delivery raises the alarm. No rule promises that a retry will arrive.",
  ],
  module: "SealedOrder",
  steps: [
    {
      code: [
        {
          path: "src/shared/db/checkout-bundles.ts",
          symbol: "sealCheckoutBundle",
        },
        { path: PRODUCER, symbol: "sealedOrderModelData" },
        { path: PRODUCER, symbol: "missingReplayData" },
        { detail: "declaration", path: RULES, symbol: "orderCoverage" },
        { detail: "declaration", path: RULES, symbol: "deliveryCoverage" },
      ],
      rules: [
        "Domain: One checkout",
        "Initially: Before the first message",
        "Initially: Required deliveries",
        "Initially: Required refund attempts",
        "Initially: Required cleanup samples",
        "Fault: a missing replay edge",
        "Init",
      ],
      title: "Start with the order and no payment row",
      values: [
        { name: "bundle", value: "order" },
        { name: "row", value: "none" },
        { name: "ledger", value: "unrecorded" },
        { name: "places and refunds", value: "0" },
      ],
      what: "The model starts on each provider clock even if an observation is absent. It requires a delivery for each allowed combination of order, row and sale. It also requires the refund attempts and both cleanup results. One control removes the replay of a live sale after row loss.",
    },
    {
      code: [
        {
          path: "src/shared/db/processed-payments.ts",
          symbol: "reserveSession",
        },
        { path: PAYMENT, symbol: "processPaymentSession" },
      ],
      rules: [
        "Action: Reserve the checkout",
        "Action: Release the reservation",
        "Action: Complete a sale",
        "Action: Refuse a sale",
        "Next",
      ],
      title: "Allow another message before settlement",
      values: [
        { name: "at the limit", value: "held" },
        {
          name: "one millisecond later",
          value: "a whole order can reclaim the row",
        },
      ],
      what: "A reservation leaves the order whole. The holder can finish the sale or record a refusal before the receipt write. A release changes only the row. The model allows a second delivery at the time limit or after it.",
    },
    {
      code: [
        { path: DELIVERIES, symbol: "observeDeliveries" },
        { path: DELIVERIES, symbol: "observeTicketHistory" },
        {
          path: "src/features/api/payment-callback.ts",
          symbol: "settlePaymentCallback",
        },
        { path: PRODUCER, symbol: "replayControls" },
        { path: PRODUCER, symbol: "replayWithFault" },
        { detail: "declaration", path: RULES, symbol: "deliveryStep" },
        { detail: "declaration", path: OUTCOMES, symbol: "deliveryLaw" },
        { detail: "declaration", path: OUTCOMES, symbol: "wholeOrder" },
      ],
      rules: [
        "Action: Deliver a payment message",
        "Law: Every delivery",
        "Law: Whole order reply",
        "Fault: a duplicate ticket after row loss",
        "Fault: a refund of a live ticket after row loss",
        "Fault: a payment in another group on receipt replay",
      ],
      title: "Book once and recover the same owner",
      values: [
        { name: "first sale", value: "1 place, 600 pence" },
        { name: "new price", value: "900 pence" },
        { name: "replay", value: "0 extra places, 0 refund requests" },
      ],
      what: "The callback runs on an isolated database. The producer compares the place count, ticket identity and payment before and after it. A whole order can restore the row from a sale, even at a new price. A receipt alone cannot create a row. The controls add a place, send a refund or post a payment outside the sale before the producer reads the effects.",
    },
    {
      code: [
        { path: RECEIPT, symbol: "keepOrderReceipt" },
        { path: RECEIPT, symbol: "keepRejectedOrderReceipt" },
        {
          path: "scripts/verify-models/sealed-order-receipts.ts",
          symbol: "observeReceipts",
        },
        { path: PRODUCER, symbol: "racingRejectedReceiptData" },
        { path: PRODUCER, symbol: "bookedRejectedReceiptData" },
        { path: PRODUCER, symbol: "receiptBooksData" },
      ],
      rules: [
        "Initially: Receipt writers",
        "Action: Keep a receipt",
        "Law: Receipt reply",
        "Fault: a booking made from a receipt",
        "Fault: a rejected charge receipt beside a racing hold",
        "Fault: a rejected charge receipt over a booked ticket",
      ],
      title: "Keep the buyer details until the holder finishes",
      what: "The receipt write is separate from the sale. A rejected order with unreadable items can leave a receipt and no payment row. One control lets a rejection replace the order while a holder needs the buyer details. Another permits the same mistake after a sale. The initial check must catch that case because the sale itself can write a receipt.",
    },
    {
      code: [
        { path: "src/shared/db/prune.ts", symbol: "runDatabasePruning" },
        { path: "src/shared/db/attendees/delete.ts", symbol: "deleteAttendee" },
        {
          path: "scripts/verify-models/sealed-order-observed.ts",
          symbol: "observeSealedOrder",
        },
        { path: PRODUCER, symbol: "pruneControls" },
        { path: PRODUCER, symbol: "earlyCleanup" },
        { detail: "declaration", path: RULES, symbol: "orderRules" },
        { detail: "declaration", path: RULES, symbol: "compileOrder" },
      ],
      rules: [
        "Action: Advance time",
        "Action: Delete the attendee",
        "Action: Lose the booking row",
        "Action: Prune the bundle",
        "Action: Prune the failure",
        "Fault: cleanup at the Stripe retry deadline",
        "Fault: cleanup at the failed payment cutoff",
      ],
      title: "Lose the order or the row in either order",
      values: [
        { name: "Stripe payment and retries", value: "4 days" },
        { name: "Square payment and retries", value: "183 days" },
        {
          name: "unprotected refusal at the default site limit",
          value: "90 days",
        },
      ],
      what: "Cleanup must keep the order through the payment window and the webhook retries. An unprotected refusal must survive its own cutoff. Two controls remove the Stripe order at four days or the refusal at 90 days. Loss of a legacy payment row leaves the ticket owner intact. An attendee delete removes the owner but not the sale or the count of places already granted. A separate reservation stays because it names no owner.",
    },
    {
      code: [
        {
          path: "src/features/api/payment-processing/session-standing.ts",
          symbol: "sessionStanding",
        },
        {
          path: "src/features/api/payment-processing/missing-order.ts",
          symbol: "missingOrderCallback",
        },
        { path: PRODUCER, symbol: "replayControls" },
        { path: PRODUCER, symbol: "lostOrderAckData" },
        { path: PRODUCER, symbol: "lostOrderRefundData" },
        { path: PRODUCER, symbol: "recordedOrderRefundData" },
        { detail: "declaration", path: OUTCOMES, symbol: "missingAnswer" },
        { detail: "declaration", path: OUTCOMES, symbol: "noWrite" },
      ],
      rules: [
        "Law: Missing order reply",
        "Fault: a lost-order alarm for a settled session",
        "Fault: a lost order that raises no alarm",
        "Fault: a refund of a lost order",
        "Fault: a refund of a settled session with no order",
        "Fault: an acknowledgement of a lost order with an alarm",
      ],
      title: "Check the alarm when the order is gone",
      what: "The producer reads the stored note and counts provider requests. An earlier settlement takes priority over a reservation. Without a settlement, a live hold waits. A stale hold or no row needs an alarm and a retry. Neither answer permits a refund on its own.",
    },
    {
      code: [
        {
          path: "scripts/verify-models/sealed-order-replay.ts",
          symbol: "observeRefunds",
        },
        {
          path: "src/features/api/payment-processing/placeholder-resume.ts",
          symbol: "replayHandledSession",
        },
        { path: PRODUCER, symbol: "pendingRefundAckData" },
        { detail: "declaration", path: RULES, symbol: "refundStep" },
        { detail: "declaration", path: OUTCOMES, symbol: "refundLaw" },
      ],
      rules: [
        "Action: Process a refund attempt",
        "Law: Every refund attempt",
        "Fault: an acknowledgement of an unfinished refund",
      ],
      title: "Finish a saved refund after cleanup",
      values: [
        { name: "first two attempts", value: "claim held, no refund" },
        {
          name: "third and fourth attempts",
          value: "one request in total, 600 pence back",
        },
      ],
      what: "A deleted listing leaves a subscription that must end before the refund. The provider refuses cancellation twice. The model permits the first attempt only after exactly two days. Cleanup removes the order just after five days. A later delivery finishes the refund. A replay must find the completed row and the same count of provider requests. A separate database check starts with a refusal at checkout and finds the same held claim after 90 days.",
    },
    {
      code: [{ detail: "declaration", path: RULES, symbol: "orderSafety" }],
      rules: [
        "Invariant: Compatible records",
        "Invariant: The checkout history",
        "Safety",
      ],
      title: "Keep the history across steps",
      what: "A step reads the previous order, payment row and sale. Each change must preserve both counts and all earlier verdicts. Time can pass without a delivery. The checker tests the start and then a step from any safe state.",
    },
  ],
  title: "A late payment message cannot book twice or refund a live ticket",
};
/* jscpd:ignore-end */
