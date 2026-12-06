import type { BundleRead } from "#db/checkout-bundles.ts";
import type { RowHolding } from "#db/processed-payments.ts";
import { unique } from "#fp";
import type { StoredPaymentFailure } from "#payment/row-state.ts";
import {
  type CallbackAnswer,
  callbackAnswerFor,
} from "#routes/api/payment-processing/missing-order.ts";
import { standingOf } from "#routes/api/payment-processing/session-standing.ts";
import {
  corruptOneFact,
  type ModelDataSource,
  type TlaFact,
  tlaModule,
  tlaRecords,
  tlaSet,
} from "#scripts/verify-models/data.ts";
import {
  answerOf,
  type BundleState,
  type Delivery,
  deliveryFields,
  LEDGER_STATES,
  type LedgerState,
  observeReadableDeliveries,
} from "#scripts/verify-models/sealed-order-deliveries.ts";
import {
  observeSealedOrder,
  ROW_STATES,
  type RowState,
  replayFields,
  retentionFields,
} from "#scripts/verify-models/sealed-order-observed.ts";
import {
  observeReceipts,
  type Receipts,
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

const BUNDLE_STATES: readonly BundleState[] = unique([
  ...BUNDLE_FOR_READ.opened,
  ...BUNDLE_FOR_READ.missing,
  ...BUNDLE_FOR_READ.unreadable,
]);

/** The production decisions that the missing-order branch executes directly:
 * `standingOf` in session-standing.ts and `callbackAnswerFor` in
 * missing-order.ts answer a session with no readable order. A test replaces
 * one to inject a fault. */
export type OrderDecisions = {
  readonly answerFor: typeof callbackAnswerFor;
  readonly standing: typeof standingOf;
};

const PRODUCTION_DECISIONS: OrderDecisions = {
  answerFor: callbackAnswerFor,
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
 * still claims its session at each sampled age, and every delivery that reads
 * an order or a receipt. */
type Observed = {
  readonly claims: readonly boolean[];
  readonly readableDeliveries: readonly Delivery[];
};

/** A delivery that finds no readable order, observed from the production
 * decisions. The standing comes from what the row and the ledger hold: a
 * finalized row names a booking, and a failed row holds a final outcome. The
 * answer table then says whether the admin is told, and what the callback
 * answers. The answer table itself does not refund. The separate replay
 * observation covers refund recovery for a handled row. */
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

/** The claims that a row in each state can make. No row claims nothing. A
 * row claims the session only while the observed standing read says so, so
 * both a live and a stale claim come from production. */
const claimsFor = (
  row: RowState,
  observedClaims: readonly boolean[],
): readonly boolean[] =>
  row === "none" ? [false] : [...new Set(observedClaims)];

/** Every delivery that finds a missing or unreadable order. */
const missingOrderDeliveries = (
  decisions: OrderDecisions,
  observedClaims: readonly boolean[],
): Delivery[] =>
  ROW_STATES.flatMap((row) =>
    LEDGER_STATES.flatMap((ledger) =>
      claimsFor(row, observedClaims).map((claimed) =>
        missingOrderDelivery(
          row,
          ledger,
          claimed,
          decisions.answerFor(
            decisions.standing({
              claimed,
              recorded: ledger === "recorded",
              row: HOLDING_FOR_ROW[row],
            }).kind,
          ),
        ),
      ),
    ),
  );

/** Every delivery outcome for one session: observed readable deliveries
 * beside the missing-order deliveries from the production decisions. */
const deliveriesWith = (
  decisions: OrderDecisions,
  observed: Observed,
): Delivery[] => [
  ...observed.readableDeliveries,
  ...missingOrderDeliveries(decisions, observed.claims),
];

/** The deliveries for the observations, built from one set of decisions. */
type DeliveriesFrom = (observed: Observed) => readonly Delivery[];

const productionDeliveries: DeliveriesFrom = (observed) =>
  deliveriesWith(PRODUCTION_DECISIONS, observed);

type ModuleChanges = {
  readonly deliveries?: DeliveriesFrom;
  readonly receipts?: (receipts: Receipts) => Receipts;
  readonly replays?: (
    facts: readonly TlaFact<typeof replayFields>[],
  ) => readonly TlaFact<typeof replayFields>[];
  readonly retention?: (
    facts: readonly TlaFact<typeof retentionFields>[],
  ) => readonly TlaFact<typeof retentionFields>[];
};

const moduleFor = async (changes: ModuleChanges = {}): Promise<string> => {
  const { replays, reservationClaims, retention } = await observeSealedOrder();
  const readableDeliveries = await observeReadableDeliveries();
  const observedReceipts = await observeReceipts();
  const deliveries = (changes.deliveries ?? productionDeliveries)({
    claims: reservationClaims,
    readableDeliveries,
  });
  const receipts = changes.receipts?.(observedReceipts) ?? observedReceipts;
  return tlaModule("SealedOrderData", [
    `BundleStates == ${tlaSet(BUNDLE_STATES)}`,
    `RowStates == ${tlaSet([...ROW_STATES, "refund_pending"])}`,
    `LedgerStates == ${tlaSet(LEDGER_STATES)}`,
    tlaRecords("DeliveryFacts", deliveryFields, deliveries),
    ...receiptTables(receipts),
    tlaRecords(
      "RetentionFacts",
      retentionFields,
      changes.retention?.(retention) ?? retention,
    ),
    tlaRecords(
      "ReplayFacts",
      replayFields,
      changes.replays?.(replays) ?? replays,
    ),
  ]);
};

/** The facts that the producer builds when a production decision has a
 * fault. Each control below is one such fault, and the checker must reject
 * it. */
export const sealedOrderDataWithFault = (
  fault: Partial<OrderDecisions>,
): ModelDataSource => {
  const decisions = { ...PRODUCTION_DECISIONS, ...fault };
  return () =>
    moduleFor({
      deliveries: (observed) => deliveriesWith(decisions, observed),
    });
};

/** The clean proof data. The check must pass. */
export const sealedOrderModelData: ModelDataSource = () => moduleFor();

const corruptDelivery =
  (
    match: Pick<Delivery, "bundle" | "ledgerBefore" | "rowBefore">,
    missingMessage: string,
    corrupt: (fact: Delivery) => Delivery,
  ): ModelDataSource =>
  () =>
    moduleFor({
      deliveries: (observed) =>
        corruptOneFact(
          productionDeliveries(observed),
          (fact) =>
            fact.bundle === match.bundle &&
            fact.rowBefore === match.rowBefore &&
            fact.ledgerBefore === match.ledgerBefore,
          missingMessage,
          corrupt,
        ),
    });

/** Corrupt the observed receipt-with-no-row delivery so it books a ticket. */
export const receiptBooksData: ModelDataSource = corruptDelivery(
  { bundle: "receipt", ledgerBefore: "unrecorded", rowBefore: "none" },
  "No receipt delivery with no row and no ledger leg exists.",
  (fact) => ({
    ...fact,
    answer: "booked",
    books: true,
    ledgerAfter: "recorded",
    rowAfter: "finalized",
  }),
);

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
    moduleFor({
      deliveries: (observed) =>
        productionDeliveries(observed).map((delivery) =>
          delivery.alarms ? change(delivery) : delivery,
        ),
    });

/** The negative control for a refund on a lost order. */
export const lostOrderRefundData = onLostOrder((delivery) => ({
  ...delivery,
  refunds: true,
}));

/** Refund after a quiet acknowledgement with only the ledger left. */
export const recordedOrderRefundData: ModelDataSource = corruptDelivery(
  { bundle: "gone", ledgerBefore: "recorded", rowBefore: "none" },
  "No missing order with only a ledger leg exists.",
  (fact) => ({ ...fact, refunds: true }),
);

export const lostOrderAckData = onLostOrder((delivery) => ({
  ...delivery,
  answer: "settled",
}));

export const earlyBundlePruneData: ModelDataSource = () =>
  moduleFor({
    retention: (facts) =>
      corruptOneFact(
        facts,
        (fact) => fact.provider === "stripe" && fact.age === fact.deadline,
        "No Stripe retry deadline fact to corrupt.",
        (fact) => ({ ...fact, removed: true }),
      ),
  });

export const pendingRefundAckData: ModelDataSource = () =>
  moduleFor({
    replays: (facts) =>
      corruptOneFact(
        facts,
        (fact) => fact.scenario === "refund" && fact.pass === 2,
        "No interrupted refund fact to corrupt.",
        (fact) => ({ ...fact, answer: "settled" }),
      ),
  });

/** A delivery that finds a racing hold with no stored outcome replaces the
 * order with a receipt. The holder then stores its ghost from the receipt. */
export const racingRejectedReceiptData: ModelDataSource = () =>
  moduleFor({
    receipts: (receipts) => ({
      ...receipts,
      rejected: [...receipts.rejected, "reserved"],
    }),
  });
