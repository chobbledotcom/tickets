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
import {
  corruptOneFact,
  type ModelDataSource,
  type TlaFact,
  tlaModule,
  tlaRecords,
  tlaSet,
} from "#scripts/verify-models/data.ts";
import type {
  ObservedReplay,
  ReplayedRow,
} from "#scripts/verify-models/deliveries.ts";
import {
  observeSealedOrder,
  replayFields,
  retentionFields,
} from "#scripts/verify-models/sealed-order-observed.ts";
import {
  type RejectedDelivery,
  ROW_STATES,
  type RowState,
  receiptsWith,
  receiptTables,
} from "#scripts/verify-models/sealed-order-receipts.ts";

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
 * still claims its session at each sampled age, what a callback with the
 * whole order gives when it finds each row with a live claim, and what it
 * gives for a session its ledger already records and whose row is gone. */
type Observed = {
  readonly claims: readonly boolean[];
  readonly healedRows: readonly ObservedReplay[];
  readonly rowReplays: Record<ReplayedRow, ObservedReplay>;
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

/** The deliveries that read an order or a receipt. Each one takes what a
 * real callback gave: the answer, the ticket it made, and the row it left.
 * A row with a live claim replays from that row. A session with no row and a
 * recorded ledger replays from the ledger, to the row the ledger holds.
 *
 * A receipt that does not serve takes the answer of its own standing, in
 * which the receipt itself shows the settle. The last branch is not an
 * observation: a fault in `receiptServes` can admit a receipt that only the
 * receipt settles, and this branch models the unsafe booking that admits. */
const readOrderDeliveries = (
  bundle: BundleState,
  receiptAnswer: Delivery,
  servesReceipt: boolean,
  observed: Observed,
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
  const replayed = ({ answer, books, rowAfter }: ObservedReplay) => ({
    ...base,
    answer: answerOf(answer),
    books,
    ledgerAfter: ledger,
    rowAfter,
  });
  if (row !== "none") {
    return [replayed(observed.rowReplays[row])];
  }
  if (ledger === "recorded") {
    return observed.healedRows.map(replayed);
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
            observed,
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

const moduleFor = async (
  deliveriesFrom: DeliveriesFrom,
  settles: typeof settlesSession,
  changeRejected?: (
    deliveries: readonly RejectedDelivery[],
  ) => readonly RejectedDelivery[],
  changeRetention?: (
    facts: readonly TlaFact<typeof retentionFields>[],
  ) => readonly TlaFact<typeof retentionFields>[],
  changeReplay?: (
    facts: readonly TlaFact<typeof replayFields>[],
  ) => readonly TlaFact<typeof replayFields>[],
): Promise<string> => {
  const {
    healedRows,
    replays,
    rejectedDeliveries,
    reservationClaims,
    retention,
    rowReplays,
    settledDeliveries,
  } = await observeSealedOrder();
  const rejected = changeRejected?.(rejectedDeliveries) ?? rejectedDeliveries;
  return tlaModule("SealedOrderData", [
    `BundleStates == ${tlaSet(BUNDLE_STATES)}`,
    `RowStates == ${tlaSet([...ROW_STATES, "refund_pending"])}`,
    `LedgerStates == ${tlaSet(LEDGER_STATES)}`,
    tlaRecords(
      "DeliveryFacts",
      deliveryFields,
      deliveriesFrom({ claims: reservationClaims, healedRows, rowReplays }),
    ),
    ...receiptTables(receiptsWith(settles, settledDeliveries, rejected)),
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
      decisions.settles,
    );
};

/** The clean proof data. The check must pass. */
export const sealedOrderModelData: ModelDataSource = () =>
  moduleFor(productionDeliveries, PRODUCTION_DECISIONS.settles);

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
      PRODUCTION_DECISIONS.settles,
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
    PRODUCTION_DECISIONS.settles,
  );

export const lostOrderAckData = onLostOrder((delivery) => ({
  ...delivery,
  answer: "settled",
}));

export const earlyBundlePruneData: ModelDataSource = () =>
  moduleFor(
    productionDeliveries,
    PRODUCTION_DECISIONS.settles,
    undefined,
    (facts) =>
      corruptOneFact(
        facts,
        (fact) => fact.provider === "stripe" && fact.age === fact.deadline,
        "No Stripe retry deadline fact to corrupt.",
        (fact) => ({ ...fact, removed: true }),
      ),
  );

export const pendingRefundAckData: ModelDataSource = () =>
  moduleFor(
    productionDeliveries,
    PRODUCTION_DECISIONS.settles,
    undefined,
    undefined,
    (facts) =>
      corruptOneFact(
        facts,
        (fact) => fact.scenario === "refund" && fact.pass === 2,
        "No interrupted refund fact to corrupt.",
        (fact) => ({ ...fact, answer: "settled" }),
      ),
  );

/** A delivery that finds a racing hold with no stored outcome replaces the
 * order with a receipt. The holder then stores its ghost from the receipt. */
export const racingRejectedReceiptData: ModelDataSource = () =>
  moduleFor(productionDeliveries, PRODUCTION_DECISIONS.settles, (deliveries) =>
    deliveries.map((delivery) =>
      delivery.row === "reserved" ? { ...delivery, receipt: true } : delivery,
    ),
  );
