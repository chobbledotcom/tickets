import { sameOn } from "#fp";
import {
  corruptOneFact,
  type ModelDataSource,
  removeOneFact,
  type TlaFact,
  tlaModule,
  tlaRecords,
  tlaSet,
} from "#scripts/verify-models/data.ts";
import {
  BUNDLES,
  type Delivery,
  type DeliveryFault,
  deliveryFields,
  LEDGER_STATES,
  observeDeliveries,
  observeFaultyReplay,
} from "#scripts/verify-models/sealed-order-deliveries.ts";
import {
  FAILURE_CUTOFF,
  observeSealedOrder,
  ROW_STATES,
  retentionFields,
} from "#scripts/verify-models/sealed-order-observed.ts";
import {
  observeReceipts,
  type Receipts,
  receiptTables,
} from "#scripts/verify-models/sealed-order-receipts.ts";
import {
  observeRefunds,
  refundFields,
} from "#scripts/verify-models/sealed-order-replay.ts";

import { orderRules } from "./sealed-order-rules.ts";

type Change<Row> = (facts: readonly Row[]) => readonly Row[];

type ModuleChanges = {
  readonly deliveries?: Change<Delivery>;
  readonly receipts?: (receipts: Receipts) => Receipts;
  readonly refunds?: Change<TlaFact<typeof refundFields>>;
  readonly retention?: Change<TlaFact<typeof retentionFields>>;
};

/** Equal observations denote one possible transition, not two sends.
 * Refund attempts keep their own identities and cumulative counts. */
const moduleFor = async (changes: ModuleChanges): Promise<string> => {
  const retention = await observeSealedOrder();
  const deliveries = await observeDeliveries();
  const receipts = await observeReceipts();
  const refunds = await observeRefunds();
  return tlaModule("SealedOrderData", [
    tlaSet("BundleStates", BUNDLES),
    tlaSet("RowStates", [...ROW_STATES, "refund_pending"]),
    tlaSet("LedgerStates", LEDGER_STATES),
    tlaRecords(
      "DeliveryFacts",
      deliveryFields,
      changes.deliveries?.(deliveries) ?? deliveries,
    ),
    ...receiptTables(changes.receipts?.(receipts) ?? receipts),
    tlaRecords(
      "RetentionFacts",
      retentionFields,
      changes.retention?.(retention) ?? retention,
    ),
    tlaRecords(
      "RefundFacts",
      refundFields,
      changes.refunds?.(refunds) ?? refunds,
    ),
    ...orderRules,
  ]);
};

const withChange =
  (changes: ModuleChanges): ModelDataSource =>
  () =>
    moduleFor(changes);

export const sealedOrderModelData = withChange({});

/** Damage an observed edge. The checker must still be able to select it. */
const corruptDelivery = (
  match: (fact: Delivery) => boolean,
  patch: Partial<Delivery>,
) =>
  withChange({
    deliveries: (facts) =>
      corruptOneFact(facts, match, "Missing delivery to corrupt.", patch),
  });

const lost = (fact: Delivery) => fact.alarms && fact.rowBefore === "none";

const ledgerOnly = (fact: Delivery) =>
  fact.rowBefore === "none" && fact.ledgerBefore === "booked";

const liveReplay = (fact: Delivery) =>
  ledgerOnly(fact) && fact.bundle === "order";

export const receiptBooksData = corruptDelivery(
  (fact) =>
    fact.bundle === "receipt" &&
    fact.ledgerBefore === "unrecorded" &&
    fact.rowBefore === "none",
  {
    answer: "booked",
    ledgerAfter: "booked",
    rowAfter: "finalized",
    ticketDelta: 1,
  },
);

const earlyCleanup = (field: "removed" | "removedFailure") =>
  withChange({
    retention: (facts) =>
      corruptOneFact(
        facts,
        (fact) =>
          fact.provider === "stripe" &&
          fact.age === (field === "removed" ? fact.deadline : FAILURE_CUTOFF),
        "No Stripe cleanup deadline fact to corrupt.",
        { [field]: true },
      ),
  });

const pruneControls = {
  earlyBundlePruneData: earlyCleanup("removed"),
  earlyFailurePruneData: earlyCleanup("removedFailure"),
};
export const { earlyBundlePruneData, earlyFailurePruneData } = pruneControls;

export const pendingRefundAckData = withChange({
  refunds: (facts) =>
    corruptOneFact(
      facts,
      (fact) => fact.pass === 2,
      "No interrupted refund fact to corrupt.",
      { answer: "settled" },
    ),
});

const extraRejection = (row: "reserved" | "finalized") =>
  withChange({
    receipts: (receipts) => ({
      ...receipts,
      rejected: [...receipts.rejected, row],
    }),
  });

export const racingRejectedReceiptData = extraRejection("reserved");
export const bookedRejectedReceiptData = extraRejection("finalized");

const sameSource = sameOn<Delivery>(
  "bundle",
  "rowBefore",
  "stale",
  "ledgerBefore",
);

/** Replace only the edge from the same observed source. */
const replayWithFault =
  (fault: DeliveryFault): ModelDataSource =>
  async () => {
    const replay = await observeFaultyReplay(fault);
    return moduleFor({
      deliveries: (facts) =>
        corruptOneFact(
          facts,
          (fact) => sameSource(fact, replay),
          "No replay from this source.",
          () => replay,
        ),
    });
  };

const replayControls = {
  duplicateTicketData: replayWithFault("duplicate"),
  liveRefundData: replayWithFault("refund"),
  missedAlarmData: replayWithFault("recorded"),
  settledAlarmData: replayWithFault("open"),
  strayPaymentData: replayWithFault("stray"),
};
export const {
  duplicateTicketData,
  liveRefundData,
  missedAlarmData,
  settledAlarmData,
  strayPaymentData,
} = replayControls;

export const lostOrderAckData = corruptDelivery(lost, { answer: "settled" });
export const lostOrderRefundData = corruptDelivery(lost, { refunds: 1 });

export const recordedOrderRefundData = corruptDelivery(
  (fact) => ledgerOnly(fact) && fact.bundle === "gone",
  { refunds: 1 },
);

export const missingReplayData = withChange({
  deliveries: (facts) =>
    removeOneFact(facts, liveReplay, "No live replay to remove."),
});
