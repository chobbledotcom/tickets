import type { ModelGuide } from "#scripts/model-guides/types.ts";

const SETTLED_ORDER = "src/features/api/payment-processing/settled-order.ts";
const PRODUCER = "scripts/verify-models/sealed-order.ts";

/** The everyday story of a sealed checkout order. */
/* jscpd:ignore-start -- static data, not code */
export const sealedOrder: ModelGuide = {
  badOutcome:
    "Cleanup loses an order before the provider's last retry, or a callback reports an unfinished refund as complete. A receipt must not create a new ticket.",
  cast: [
    {
      meaning:
        "The whole order of a Stripe or Square checkout, kept in our database. Only the payment provider holds the token that opens it.",
      term: "sealed order",
    },
    {
      meaning:
        "The copy that a settled session keeps in place of its order. It holds the lines and the thank-you link, and no personal details.",
      term: "receipt",
    },
    {
      meaning:
        "One provider callback, or one visit of the buyer to the return page. Both read the order and give the same answer.",
      term: "delivery",
    },
    {
      meaning:
        "The temporary payment row. It can hold a reservation, a booking, an unfinished refund, or a final failure.",
      term: "row",
    },
    {
      meaning:
        "The durable record of money. recorded means at least one leg for the session. A booking and a refunded placeholder both write legs. A refund for an order that fails its checks writes none.",
      term: "ledger",
    },
    {
      meaning:
        "A session whose row holds a final result, or whose ledger holds a leg.",
      term: "settled",
    },
    {
      meaning:
        "The producer runs the real cleanup, attendee delete, and callback in an isolated database. Other delivery facts describe the replay branches.",
      term: "fact",
    },
  ],
  claim:
    "Keep the order through the retry deadline. Preserve a refund claim until the work has a result or the recovery process takes over. Replay a receipt without a new reservation.",
  limits: [
    "The model uses one session and selected ages for Stripe and Square. Direct database edits are outside the model.",
    "It assumes the atomic booking batch. It does not prove SQL atomicity or row locks.",
    "A delivery that finds a live reservation and a pruned order waits and raises no alarm. Once the reservation is stale, the next delivery raises the alarm.",
    "A real callback gives the answer for a whole order beside each row that claims its session. The ledger replay with no row and the result for each row state are copied from the code, not observed. The webhook tests for sealed orders catch a drift between them.",
    "A SumUp order rests in its own row, with its own cleanup and recovery machine. The model does not cover that row or its receipt.",
    "The rows after which a refused charge writes its receipt are copied from the code, not observed. The webhook tests for sealed orders check them.",
    "A failed session with no ledger leg is forgotten when retention deletes both its row and its receipt. A later delivery then raises the alarm for it.",
    "It does not prove that a callback, a receipt write, or a prune ever happens.",
  ],
  module: "SealedOrder",
  safety:
    "A booking has ledger entries. A receipt has no reservation or unfinished refund. A lost-order alarm requires a retry. A quiet ledger-only reply cannot refund.",
  steps: [
    {
      code: [
        {
          path: "src/shared/db/checkout-bundles.ts",
          symbol: "sealCheckoutBundle",
        },
      ],
      rules: ["Init", "TypeOK"],
      title: "Start after checkout",
      values: [
        { name: "bundle", value: "order" },
        { name: "row", value: "none" },
        { name: "ledger", value: "unrecorded" },
        { name: "tickets", value: "0" },
      ],
      what: "Checkout seals the whole order before the buyer goes to the provider. No delivery has arrived, so there is no row and no ledger leg.",
    },
    {
      code: [
        {
          path: "src/features/api/payment-processing/index.ts",
          symbol: "processPaymentSession",
        },
      ],
      rules: [
        "ReserveStep",
        "PendingReservation",
        "SetRow",
        "SettleBooked",
        "SettleFailed",
        "ReleaseReserved",
        "KeepBookingState",
        "KeepMissingOrderVerdicts",
        "KeepDeliveryVerdicts",
      ],
      title: "The first delivery reserves the row and settles it",
      values: [
        { name: "row", value: "none, then reserved, then finalized or failed" },
        { name: "ledger after", value: "recorded, or none for a failed check" },
        { name: "tickets after a booking", value: "1" },
      ],
      what: "A delivery reserves the row. While the reservation is pending, it can book a ticket, refuse the order, or save a placeholder that still needs a refund. A step that changes only the row keeps the tickets, the ledger, and every earlier verdict.",
    },
    {
      code: [
        { path: SETTLED_ORDER, symbol: "keepOrderReceipt" },
        {
          path: "src/shared/db/checkout-bundles.ts",
          symbol: "rewriteCheckoutBundle",
        },
        { path: PRODUCER, symbol: "receiptBooksData" },
      ],
      rules: [
        "KeepReceipt",
        "SetBundle",
        "FinalRows",
        "NoReservationBesideReceipt",
      ],
      title: "A settled session keeps only a receipt",
      values: [
        { name: "row before", value: "finalized or failed" },
        { name: "bundle before", value: "order" },
        { name: "bundle after", value: "receipt" },
      ],
      what: "A separate write replaces the order with a receipt. The write changes only the sealed row. If a crash leaves the order in place, a replay of the final row writes the receipt again. The receipt-books control lets a receipt that only the ledger or the receipt itself settles serve the replay. The model then books from the receipt. In live code the separate replay guard refuses to reserve a row for a receipt.",
    },
    {
      code: [
        { path: SETTLED_ORDER, symbol: "keepRejectedOrderReceipt" },
        {
          path: "src/features/api/payment-processing/rejected-target.ts",
          symbol: "settleRejectedCharge",
        },
        {
          path: "scripts/verify-models/deliveries.ts",
          symbol: "observeDeliveries",
        },
        {
          path: "scripts/verify-models/sealed-order-receipts.ts",
          symbol: "rejectedRowsAfter",
        },
        { path: PRODUCER, symbol: "racingRejectedReceiptData" },
      ],
      rules: ["KeepReceipt", "NoReservationBesideReceipt", "Coverage"],
      title: "A refused charge keeps its order until its ghost is stored",
      values: [
        { name: "row before", value: "failed, or none" },
        { name: "racing hold", value: "reserved: the order stays whole" },
        { name: "bundle after", value: "receipt" },
      ],
      what: "The payment provider can report a paid charge that the site cannot read. The site refunds it and stores a ghost with no tickets. The ghost reads the buyer from the order. So the order becomes a receipt only after the ghost and the stored result are saved. If the order cannot read as a booking, no ghost can be saved, and the row goes back to none. A delivery that finds another delivery's hold with no stored result leaves the order whole. The racing-hold control lets that delivery write the receipt, and the model shows a receipt beside a reservation.",
    },
    {
      code: [
        { path: "src/shared/db/prune.ts", symbol: "runDatabasePruning" },
        {
          path: "src/shared/square/limits.ts",
          symbol: "SQUARE_NATIVE_LIFETIME_MS",
        },
      ],
      rules: [
        "AdvanceTime",
        "KeepOrderState",
        "RetentionSafe",
        "PruneBundle",
        "DeleteRow",
        "RowGoes",
      ],
      title: "The sealed row and the payment row can disappear",
      values: [
        { name: "prune", value: "order or receipt becomes gone" },
        { name: "retention", value: "finalized or failed becomes none" },
        { name: "ledger", value: "unchanged" },
      ],
      what: "The provider deadline is how long the provider's checkout takes payment, then its webhook retries. It does not come from our cleanup settings. The model observes what the actual cleanup removes before, at, and after that deadline. Time passing changes no order, row, ledger, or verdict. The Square order exists before the link, but its age starts at the bind. An attendee delete has no age requirement. The ledger keeps its entries.",
    },
    {
      code: [
        {
          path: "scripts/verify-models/sealed-order-observed.ts",
          symbol: "observeSealedOrder",
        },
        {
          path: "src/features/api/payment-processing/placeholder-resume.ts",
          symbol: "replayHandledSession",
        },
        { path: PRODUCER, symbol: "pendingRefundAckData" },
      ],
      rules: [
        "StartRefund",
        "ResumeRefund",
        "SafeReplay",
        "ObserveReplay",
        "Coverage",
      ],
      title: "A saved placeholder still needs its refund",
      what: "A refused subscription cancellation keeps the refund claim and asks for a retry. After cleanup, a retry can finish the same refund. A later replay does not issue it again.",
    },
    {
      code: [
        {
          path: "src/features/api/payment-processing/classify.ts",
          symbol: "classifySessionIntent",
        },
        {
          path: "src/features/api/payment-processing/session-standing.ts",
          symbol: "sessionStanding",
        },
        {
          path: "src/features/api/payment-processing/missing-order.ts",
          symbol: "missingOrderCallback",
        },
        { path: PRODUCER, symbol: "settledAlarmData" },
        { path: PRODUCER, symbol: "missedAlarmData" },
        { path: PRODUCER, symbol: "lostOrderRefundData" },
        { path: PRODUCER, symbol: "recordedOrderRefundData" },
        { path: PRODUCER, symbol: "lostOrderAckData" },
      ],
      rules: [
        "DeliveryStep",
        "Settled",
        "AlarmsWhenSettled",
        "MissesAlarm",
        "RefundsLostOrder",
      ],
      title: "A delivery with no order asks whether the session is settled",
      values: [
        { name: "bundle", value: "gone" },
        { name: "ledger only", value: "answer settled, no alarm or refund" },
        { name: "not settled", value: "alarm, retry, no refund" },
        { name: "stale reservation", value: "alarm, retry, no refund" },
      ],
      what: "A lost order with no settlement or live reservation raises the alarm and asks for a retry. A live reservation waits without an alarm. A stale reservation claims nothing, so it raises the alarm. The controls check that neither an alarm nor a quiet ledger-only reply can refund. A handled row can still resume saved refund work.",
    },
    {
      code: [
        { path: PRODUCER, symbol: "sealedOrderModelData" },
        {
          path: "src/features/api/payment-processing/index.ts",
          symbol: "processPaymentSession",
        },
      ],
      rules: [
        "BooksFromReceipt",
        "KeepsRecordedReceipt",
        "LedgerMatchesSettlement",
      ],
      title: "A readable order replays from the row or the ledger",
      values: [
        { name: "reserved row", value: "held" },
        { name: "final row", value: "replay" },
        {
          name: "receipt with no row",
          value: "settled, with no reservation or alarm",
        },
      ],
      what: "An allowed attendee delete, or retention, removes the payment row. The receipt was written only after a final row, so it shows that the session settled. A delivery that finds it answers settled without a payment row, a ticket, or an alarm, whether or not a ledger leg remains.",
    },
    {
      code: [{ path: PRODUCER, symbol: "sealedOrderModelData" }],
      rules: ["Next", "Safety"],
      title: "Safety joins the relations and the verdicts",
      values: [
        { name: "ticket or booked row", value: "needs a ledger leg" },
        { name: "receipt", value: "never beside a reserved row" },
        {
          name: "verdicts",
          value: "a failure stays visible after later steps",
        },
      ],
      what: "Each step must preserve the state rules and the verdicts. The model does not require an enabled step to occur.",
    },
  ],
  title: "A sealed checkout order books once and never raises a false alarm",
};
/* jscpd:ignore-end */
