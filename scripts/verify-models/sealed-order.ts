import type { BundleRead } from "#db/checkout-bundles.ts";
import type { RowHolding } from "#db/processed-payments.ts";
import type { StoredPaymentFailure } from "#payment/row-state.ts";
import type { CallbackOutcome } from "#routes/api/payment-callback.ts";
import { settlesSession } from "#routes/api/payment-processing/index.ts";
import {
  type CallbackAnswer,
  callbackAnswerFor,
} from "#routes/api/payment-processing/missing-order.ts";
import {
  receiptServes,
  standingOf,
} from "#routes/api/payment-processing/session-standing.ts";
import type { PaymentResult } from "#routes/api/webhook-types.ts";
import {
  corruptOneFact,
  type ModelDataSource,
  type TlaFact,
  tlaModule,
  tlaRecords,
  tlaSet,
} from "#scripts/verify-models/data.ts";
import {
  observeSealedOrder,
  type ReplayedRow,
  replayFields,
  retentionFields,
} from "#scripts/verify-models/sealed-order-observed.ts";

/** What the sealed row holds for one session. `order` is the whole order,
 * `receipt` is the copy with no personal details that a settled session
 * keeps, and `gone` is a pruned row. The `Record` keys on the production
 * read statuses, so a new status is a type error here: `opened` covers both
 * an order and a receipt, and a row that will not open reads like a pruned
 * one, because both go down the same missing-order branch. */
const BUNDLE_FOR_READ: Record<BundleRead["status"], readonly BundleState[]> = {
  missing: ["gone"],
  opened: ["order", "receipt"],
  unreadable: ["gone"],
};

const BUNDLE_STATES = ["order", "receipt", "gone"] as const;
type BundleState = (typeof BUNDLE_STATES)[number];

/** The processed_payments row. `finalized` holds a booking, `failed` holds a
 * final handled outcome such as a refunded placeholder. */
const ROW_STATES = ["none", "reserved", "finalized", "failed"] as const;
type RowState = (typeof ROW_STATES)[number];

/** Whether the ledger holds any leg in the session's event groups. Both a
 * booking and a refunded placeholder write legs. */
const LEDGER_STATES = ["unrecorded", "recorded"] as const;
type LedgerState = (typeof LEDGER_STATES)[number];

/** The answers one delivery of this model can give, named by the callback
 * outcome that each becomes. */
const ANSWERS = [
  "booked",
  "held",
  "settled",
  "unreadable",
] as const satisfies readonly CallbackOutcome["kind"][];
type Answer = (typeof ANSWERS)[number];

/* jscpd:ignore-start -- static data, not code */
const deliveryFields = {
  alarms: "Bool",
  answer: "Str",
  books: "Bool",
  bundle: "Str",
  claimed: "Bool",
  ledgerAfter: "Str",
  ledgerBefore: "Str",
  refunds: "Bool",
  rowAfter: "Str",
  rowBefore: "Str",
} as const;
/* jscpd:ignore-end */

type Delivery = {
  readonly alarms: boolean;
  readonly answer: Answer;
  readonly books: boolean;
  readonly bundle: BundleState;
  /** Whether the payment row still claims the session. The standing read
   * observed in sealed-order-observed.ts decides it from the row's age. */
  readonly claimed: boolean;
  readonly ledgerAfter: LedgerState;
  readonly ledgerBefore: LedgerState;
  readonly refunds: boolean;
  readonly rowAfter: RowState;
  readonly rowBefore: RowState;
};

/** The production decisions that the producer executes: `standingOf` in
 * session-standing.ts and `callbackAnswerFor` in missing-order.ts answer a
 * session with no readable order, `receiptServes` in session-standing.ts says
 * whether a receipt stands for the order, and `settlesSession` in index.ts
 * says which results write the receipt. A test replaces one to inject a
 * fault. */
export type OrderDecisions = {
  readonly answerFor: typeof callbackAnswerFor;
  readonly receiptServes: typeof receiptServes;
  readonly settles: typeof settlesSession;
  readonly standing: typeof standingOf;
};

const PRODUCTION_DECISIONS: OrderDecisions = {
  answerFor: callbackAnswerFor,
  receiptServes,
  settles: settlesSession,
  standing: standingOf,
};

/** The final handled outcome that a failed row holds. */
const HANDLED_OUTCOME: StoredPaymentFailure = {
  error: "The payment was refunded.",
  refunded: true,
};

/** What each row state holds, as `rowHolding` reads it: a booking, a final
 * outcome, or nothing. A reserved row holds neither yet. */
const HOLDING_FOR_ROW: Record<RowState, RowHolding> = {
  failed: { failure: HANDLED_OUTCOME, kind: "handled" },
  finalized: { attendeeId: 1, kind: "booked" },
  none: { kind: "none" },
  reserved: { kind: "none" },
};

/** What the producer observed with real callbacks: whether a reserved row
 * still claims its session at each sampled age, and what a callback with the
 * whole order answers when it finds each row with a live claim. */
type Observed = {
  readonly claims: readonly boolean[];
  readonly rowReplays: Record<ReplayedRow, CallbackOutcome["kind"]>;
};

/** The answer of a callback outcome. An outcome outside the model stops the
 * producer, so a new production answer cannot pass as one of these. */
const answerOf = (kind: CallbackOutcome["kind"]): Answer => {
  const answer = ANSWERS.find((known) => known === kind);
  if (answer === undefined) {
    throw new Error(`The sealed order model holds no answer "${kind}".`);
  }
  return answer;
};

/** A delivery that finds no readable order, observed from the production
 * decisions. The standing comes from what the row and the ledger hold: a
 * finalized row names a booking, and a failed row holds a final outcome. The
 * answer table then says whether the admin is told, and what the callback
 * answers. The answer table itself does not refund. The separate replay
 * observation covers refund recovery for a handled row. A receipt of a
 * session that nothing settled takes this path too. */
const missingOrderDelivery = (
  row: RowState,
  ledger: LedgerState,
  claimed: boolean,
  answer: CallbackAnswer,
): Delivery => ({
  alarms: answer.reportsLostOrder,
  answer: answerOf(answer.outcome.kind),
  books: false,
  bundle: "gone",
  claimed,
  ledgerAfter: ledger,
  ledgerBefore: ledger,
  refunds: false,
  rowAfter: row,
  rowBefore: row,
});

/** The deliveries that read an order or a receipt. A row with a live claim
 * takes the answer that a real callback gave for that row. The rest is a
 * transcription of `replaySessionFromLedger` in index.ts. The webhook tests
 * in sealed-order-settled.test.ts and sealed-order-gone.test.ts run these
 * branches end to end, and they fail when production drifts from it:
 * - no row with a recorded ledger replays from the ledger and heals the row,
 *   to finalized for a live owner or to failed for an orphaned one;
 * - no row with no ledger leg books fresh. For a whole order, reserve and
 *   settle model this path. A fault in `receiptServes` can admit a receipt
 *   instead. This branch models that unsafe booking. The live receipt
 *   replay guard would refuse to reserve even after that classification.
 * A receipt that does not serve takes the answer of its own standing, in
 * which the receipt itself shows the settle. */
const readOrderDeliveries = (
  bundle: BundleState,
  receiptAnswer: Delivery,
  servesReceipt: boolean,
  rowReplays: Observed["rowReplays"],
): Delivery[] => {
  const { claimed, ledgerBefore: ledger, rowBefore: row } = receiptAnswer;
  if (bundle === "receipt" && !servesReceipt) {
    return [{ ...receiptAnswer, bundle }];
  }
  const base = {
    alarms: false,
    bundle,
    claimed,
    ledgerBefore: ledger,
    refunds: false,
    rowBefore: row,
  } as const;
  if (row !== "none") {
    return [
      {
        ...base,
        answer: answerOf(rowReplays[row]),
        books: false,
        ledgerAfter: ledger,
        rowAfter: row,
      },
    ];
  }
  if (ledger === "recorded") {
    return (["finalized", "failed"] as const).map((rowAfter) => ({
      ...base,
      answer: rowAfter === "finalized" ? "booked" : "settled",
      books: false,
      ledgerAfter: ledger,
      rowAfter,
    }));
  }
  if (bundle === "receipt") {
    return [
      {
        ...base,
        answer: "booked",
        books: true,
        ledgerAfter: "recorded",
        rowAfter: "finalized",
      },
    ];
  }
  return [];
};

const readableBundles = BUNDLE_FOR_READ.opened;

/** The claims that a row in each state can make. No row claims nothing. A
 * row claims the session only while the observed standing read says so, so
 * both a live and a stale claim come from production. */
const claimsFor = (
  row: RowState,
  observedClaims: readonly boolean[],
): readonly boolean[] =>
  row === "none" ? [false] : [...new Set(observedClaims)];

/** The deliveries for one row, ledger and claim. A stale reservation does
 * not stop `reserveSession`, so the delivery takes the row over like a fresh
 * reservation. Only a live claim, or no row, reaches the replay branches. */
const deliveriesFor = (
  decisions: OrderDecisions,
  observed: Observed,
  row: RowState,
  ledger: LedgerState,
  claimed: boolean,
): Delivery[] => {
  // `sessionStanding` counts a kept receipt as a settle, like a ledger leg.
  const standingWith = (receipt: boolean) =>
    decisions.standing({
      claimed,
      recorded: receipt || ledger === "recorded",
      row: HOLDING_FOR_ROW[row],
    });
  const answerFrom = (standing: ReturnType<typeof standingWith>) =>
    missingOrderDelivery(
      row,
      ledger,
      claimed,
      decisions.answerFor(standing.kind),
    );
  const receiptStanding = standingWith(true);
  const missing = answerFrom(standingWith(false));
  // A receipt is written only after a final row, and a delivery that reads
  // one never reserves, so no receipt sits beside a reserved row.
  const bundles = readableBundles.filter(
    (bundle) => !(bundle === "receipt" && row === "reserved"),
  );
  const replays =
    claimed === (row !== "none")
      ? bundles.flatMap((bundle) =>
          readOrderDeliveries(
            bundle,
            answerFrom(receiptStanding),
            decisions.receiptServes(receiptStanding),
            observed.rowReplays,
          ),
        )
      : [];
  return [...replays, missing];
};

/** Every delivery outcome for one session. */
const deliveriesWith = (
  decisions: OrderDecisions,
  observed: Observed,
): Delivery[] =>
  ROW_STATES.flatMap((row) =>
    LEDGER_STATES.flatMap((ledger) =>
      claimsFor(row, observed.claims).flatMap((claimed) =>
        deliveriesFor(decisions, observed, row, ledger, claimed),
      ),
    ),
  );

/** The deliveries for the observations, built from one set of decisions. */
type DeliveriesFrom = (observed: Observed) => readonly Delivery[];

const productionDeliveries: DeliveriesFrom = (observed) =>
  deliveriesWith(PRODUCTION_DECISIONS, observed);

/** The results that `processPaymentSession` can hold when it leaves each row
 * state, and so decide whether to write the receipt. This table is a
 * transcription: each row state names results that index.ts gives. The
 * receipt itself is observed only through `settlesSession`. The outcome
 * table in sealed-order-settled.test.ts checks which sessions keep a receipt
 * end to end, so it fails when a result here no longer leaves its row. */
const RESULTS_FOR_ROW: Record<RowState, readonly PaymentResult[]> = {
  failed: [
    // A refund that went through, such as a refunded placeholder.
    { error: "The payment was refunded.", refunded: true, success: false },
    // A session that the ledger already holds with no live booking. It
    // names no refund at all.
    {
      error: "This payment has already been processed.",
      status: 200,
      success: false,
    },
  ],
  // A booking.
  finalized: [
    { attendee: { id: 1 }, listingId: 1, success: true, ticketTokens: [] },
  ],
  // A refund that did not go through. The row is released for the retry.
  none: [{ error: "The refund failed.", refunded: false, success: false }],
  // Another delivery holds the reservation.
  reserved: [
    { error: "Another delivery is at work.", status: 409, success: false },
  ],
};

/** Whether the order gives way to a receipt after a row state. Every result
 * that leaves the same row must agree, so a rule that splits them stops the
 * producer. */
const writesReceiptAfter =
  (settles: OrderDecisions["settles"]) =>
  (row: RowState): boolean => {
    const answers = new Set(RESULTS_FOR_ROW[row].map(settles));
    if (answers.size !== 1) {
      throw new Error(
        `The results that leave a ${row} row disagree on the receipt.`,
      );
    }
    return answers.has(true);
  };

/** The row states after which the order gives way to a receipt, observed
 * from the production rule. */
const receiptRowsWith = (settles: OrderDecisions["settles"]): RowState[] =>
  ROW_STATES.filter(writesReceiptAfter(settles));

const RECEIPT_ROWS: readonly RowState[] = receiptRowsWith(
  PRODUCTION_DECISIONS.settles,
);

const receiptFields = { rowBefore: "Str" } as const;

const moduleFor = async (
  deliveriesFrom: DeliveriesFrom,
  receiptRows: readonly RowState[],
  changeRetention?: (
    facts: readonly TlaFact<typeof retentionFields>[],
  ) => readonly TlaFact<typeof retentionFields>[],
  changeReplay?: (
    facts: readonly TlaFact<typeof replayFields>[],
  ) => readonly TlaFact<typeof replayFields>[],
): Promise<string> => {
  const { replays, reservationClaims, retention, rowReplays } =
    await observeSealedOrder();
  return tlaModule("SealedOrderData", [
    `BundleStates == ${tlaSet(BUNDLE_STATES)}`,
    `RowStates == ${tlaSet([...ROW_STATES, "refund_pending"])}`,
    `LedgerStates == ${tlaSet(LEDGER_STATES)}`,
    tlaRecords(
      "DeliveryFacts",
      deliveryFields,
      deliveriesFrom({ claims: reservationClaims, rowReplays }),
    ),
    tlaRecords(
      "ReceiptFacts",
      receiptFields,
      receiptRows.map((rowBefore) => ({ rowBefore })),
    ),
    tlaRecords(
      "RetentionFacts",
      retentionFields,
      changeRetention?.(retention) ?? retention,
    ),
    tlaRecords("ReplayFacts", replayFields, changeReplay?.(replays) ?? replays),
  ]);
};

/** The facts that the producer builds when a production decision has a
 * fault. Each control below is one such fault, and the checker must reject
 * it. */
export const sealedOrderDataWithFault = (
  fault: Partial<OrderDecisions>,
): ModelDataSource => {
  const decisions = { ...PRODUCTION_DECISIONS, ...fault };
  return async () =>
    moduleFor(
      (observed) => deliveriesWith(decisions, observed),
      receiptRowsWith(decisions.settles),
    );
};

/** The clean proof data. The check must pass. */
export const sealedOrderModelData: ModelDataSource = () =>
  moduleFor(productionDeliveries, RECEIPT_ROWS);

/** Admit a receipt that only the ledger or the receipt itself settles to
 * the modeled booking path. */
export const receiptBooksData: ModelDataSource = sealedOrderDataWithFault({
  receiptServes: (standing) =>
    standing.kind === "recorded" || receiptServes(standing),
});

/** The negative control for an alarm for a settled session: the standing
 *  reads a refunded session as open. */
export const settledAlarmData: ModelDataSource = sealedOrderDataWithFault({
  standing: (facts) =>
    facts.row.kind === "handled" ? { kind: "open" } : standingOf(facts),
});

/** The negative control for a lost order that the admin never hears of: the
 *  answer table answers an open session as it answers one that the ledger
 *  holds, settled and quiet. */
export const missedAlarmData: ModelDataSource = sealedOrderDataWithFault({
  answerFor: (kind) => callbackAnswerFor(kind === "open" ? "recorded" : kind),
});

const onLostOrder =
  (change: (delivery: Delivery) => Delivery): ModelDataSource =>
  () =>
    moduleFor(
      (observed) =>
        productionDeliveries(observed).map((delivery) =>
          delivery.alarms ? change(delivery) : delivery,
        ),
      RECEIPT_ROWS,
    );

/** The negative control for a refund on a lost order. */
export const lostOrderRefundData = onLostOrder((delivery) => ({
  ...delivery,
  refunds: true,
}));

/** Refund after a quiet acknowledgement with only the ledger left. */
export const recordedOrderRefundData: ModelDataSource = () =>
  moduleFor(
    (observed) =>
      corruptOneFact(
        productionDeliveries(observed),
        (fact) =>
          fact.bundle === "gone" &&
          fact.rowBefore === "none" &&
          fact.ledgerBefore === "recorded",
        "No missing order with only a ledger leg exists.",
        (fact) => ({ ...fact, refunds: true }),
      ),
    RECEIPT_ROWS,
  );

export const lostOrderAckData = onLostOrder((delivery) => ({
  ...delivery,
  answer: "settled",
}));

export const earlyBundlePruneData: ModelDataSource = () =>
  moduleFor(productionDeliveries, RECEIPT_ROWS, (facts) =>
    corruptOneFact(
      facts,
      (fact) => fact.provider === "stripe" && fact.age === fact.deadline,
      "No Stripe retry deadline fact to corrupt.",
      (fact) => ({ ...fact, removed: true }),
    ),
  );

export const pendingRefundAckData: ModelDataSource = () =>
  moduleFor(productionDeliveries, RECEIPT_ROWS, undefined, (facts) =>
    corruptOneFact(
      facts,
      (fact) => fact.scenario === "refund" && fact.pass === 2,
      "No interrupted refund fact to corrupt.",
      (fact) => ({ ...fact, answer: "settled" }),
    ),
  );
