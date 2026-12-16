import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { FakeTime } from "@std/testing/time";
import { stateCell } from "#scripts/fp.ts";
import { sealedOrderDataWithFault } from "#scripts/verify-models/sealed-order.ts";
import { observeReadableDeliveries } from "#scripts/verify-models/sealed-order-deliveries.ts";
import {
  isReceiptBundle,
  observeSealedOrder,
} from "#scripts/verify-models/sealed-order-observed.ts";
import {
  observeReceipts,
  settledReceiptRowsFrom,
} from "#scripts/verify-models/sealed-order-receipts.ts";
import { MODEL_TIME } from "#scripts/verify-models/subscriptions/environment.ts";
import { CHECKOUT_BUNDLE_RETENTION_MS } from "#shared/limits.ts";
import { members, records } from "#test-utils/tla-data.ts";
import { registeredModel } from "./registered-model.ts";

const { data: sealedOrderModelData, controls } = registeredModel("SealedOrder");
const [
  receiptBooksData,
  settledAlarmData,
  missedAlarmData,
  lostOrderRefundData,
  recordedOrderRefundData,
  lostOrderAckData,
  earlyBundlePruneData,
  pendingRefundAckData,
  racingRejectedReceiptData,
] = controls.map((control) => control.data);

type Fields = Record<string, string | number | boolean>;

/** A delivery fact as the clean module emits it: the bundle, the row and the
 * ledger it finds, its answer, and what it changes. A row claims its session
 * unless the change says the claim is stale. */
const fact = (
  bundle: string,
  rowBefore: string,
  ledgerBefore: string,
  answer: string,
  change: Fields = {},
) => ({
  alarms: false,
  answer,
  books: false,
  bundle,
  claimed: rowBefore !== "none",
  ledgerAfter: ledgerBefore,
  ledgerBefore,
  refunds: false,
  rowAfter: rowBefore,
  rowBefore,
  ...change,
});

const ALARM = { alarms: true };
const STALE = { claimed: false };

/** Every delivery that finds no readable order. Only a session that is not
 * settled, and that no live reservation holds, raises the alarm. Each row
 * that exists has a live claim, then a stale one. */
/* jscpd:ignore-start -- static data, not code */
const MISSING_CASES: [string, string, string, Fields?][] = [
  ["none", "unrecorded", "unreadable", ALARM],
  ["none", "recorded", "settled"],
  ["reserved", "unrecorded", "held"],
  ["reserved", "unrecorded", "unreadable", { ...ALARM, ...STALE }],
  ["reserved", "recorded", "settled"],
  ["reserved", "recorded", "settled", STALE],
  ["finalized", "unrecorded", "settled"],
  ["finalized", "unrecorded", "settled", STALE],
  ["finalized", "recorded", "settled"],
  ["finalized", "recorded", "settled", STALE],
  ["failed", "unrecorded", "settled"],
  ["failed", "unrecorded", "settled", STALE],
  ["failed", "recorded", "settled"],
  ["failed", "recorded", "settled", STALE],
];
/* jscpd:ignore-end */

const MISSING = MISSING_CASES.map(([row, ledger, answer, change]) =>
  fact("gone", row, ledger, answer, change),
);

const HEALED_BOOKED = { rowAfter: "finalized" };
const HEALED_FAILED = { rowAfter: "failed" };
const RECEIPT_BOOKING = fact("receipt", "none", "unrecorded", "booked", {
  books: true,
  ledgerAfter: "recorded",
  rowAfter: "finalized",
});

/** A reserved or final row decides the answer, whatever the bundle and the
 * ledger hold. The facts run ledger by ledger, then bundle by bundle. No
 * receipt sits beside a reserved row, so that pair has no fact. */
const ROW_ANSWERS = [
  ["reserved", "held"],
  ["finalized", "booked"],
  ["failed", "settled"],
] as const;

const ROW_DECIDES = ROW_ANSWERS.flatMap(([row, answer]) =>
  ["unrecorded", "recorded"].flatMap((ledger) =>
    row === "reserved"
      ? [fact("order", row, ledger, answer)]
      : [
          fact("order", row, ledger, answer),
          fact("receipt", row, ledger, answer),
        ],
  ),
);

/** The deliveries that find no row. A ledger leg heals the row, and a
 * receipt with no leg shows the settle by itself. */
const READABLE_HEAD = [
  fact("receipt", "none", "unrecorded", "settled"),
  fact("order", "none", "recorded", "booked", HEALED_BOOKED),
  fact("order", "none", "recorded", "settled", HEALED_FAILED),
  fact("receipt", "none", "recorded", "settled"),
];

/** Every delivery that reads an order or a receipt. */
const READABLE = [...READABLE_HEAD, ...ROW_DECIDES];

/** The observed deliveries repeat the receipt with no row and a recorded
 * ledger, because an orphaned sale and a live booking both answer it. */
const OBSERVED_READABLE = [
  ...READABLE_HEAD,
  fact("receipt", "none", "recorded", "settled"),
  ...ROW_DECIDES,
];

const deliveries = async (data: () => Promise<string>) =>
  records(await data(), "DeliveryFacts");

const goneOnly = (facts: Fields[]) =>
  facts.filter((delivery) => delivery.bundle === "gone");

describe("sealed order checker data", () => {
  it("keeps the fake clock active throughout refund replay pruning", async () => {
    const originalTick = FakeTime.prototype.tick;
    const ticks = stateCell<{ clockNow: number; wallNow: number }[]>([]);
    using _tick = stub(
      FakeTime.prototype,
      "tick",
      function (this: FakeTime, ms?: number) {
        originalTick.call(this, ms);
        ticks.update((entries) => [
          ...entries,
          { clockNow: this.now, wallNow: Date.now() },
        ]);
      },
    );

    await observeSealedOrder();

    expect(
      ticks.get().filter(({ clockNow, wallNow }) => wallNow !== clockNow),
    ).toEqual([]);
    expect(ticks.get().map(({ wallNow }) => wallNow)).toContain(
      Date.parse(MODEL_TIME) + CHECKOUT_BUNDLE_RETENTION_MS + 1,
    );
  });

  it("names the bundle, row and ledger states", async () => {
    const data = await sealedOrderModelData();

    expect(members(data, "BundleStates")).toEqual(["order", "receipt", "gone"]);
    expect(members(data, "RowStates")).toEqual([
      "none",
      "reserved",
      "finalized",
      "failed",
      "refund_pending",
    ]);
    expect(members(data, "LedgerStates")).toEqual(["unrecorded", "recorded"]);
  });

  it("answers a missing order as settled once the session is settled, and raises the alarm otherwise", async () => {
    expect(goneOnly(await deliveries(sealedOrderModelData))).toEqual(MISSING);
  });

  it("a reservation claims its session through the stale limit and not after it", async () => {
    expect((await observeSealedOrder()).reservationClaims).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("real callbacks observe every readable order and receipt delivery", async () => {
    expect(await observeReadableDeliveries()).toEqual(OBSERVED_READABLE);
  });

  it("replays a readable order from the row or the ledger, and answers a receipt with no row as settled", async () => {
    const facts = await deliveries(sealedOrderModelData);

    expect(facts.filter((delivery) => delivery.bundle !== "gone")).toEqual(
      READABLE,
    );
  });

  it("writes each observed receipt only after the rows that its writer accepts", async () => {
    const receipts = await observeReceipts();
    expect(receipts.settledCases).toEqual([
      { row: "finalized", wroteReceipt: true },
      { row: "finalized", wroteReceipt: true },
      { row: "failed", wroteReceipt: true },
      { row: "failed", wroteReceipt: true },
      { row: "failed", wroteReceipt: true },
      { row: "none", wroteReceipt: false },
      { row: "reserved", wroteReceipt: false },
      { row: "refund_pending", wroteReceipt: false },
    ]);
    expect(receipts.settled).toEqual(["finalized", "failed"]);
    expect(records(await sealedOrderModelData(), "ReceiptFacts")).toEqual([
      { rowBefore: "finalized" },
      { rowBefore: "failed" },
    ]);
    expect(receipts.rejectedCases).toEqual([
      { row: "failed", wroteReceipt: true },
      { row: "none", wroteReceipt: true },
      { row: "reserved", wroteReceipt: false },
      { row: "finalized", wroteReceipt: false },
      { row: "failed", wroteReceipt: true },
      { row: "none", wroteReceipt: false },
      { row: "refund_pending", wroteReceipt: false },
      { row: "failed", wroteReceipt: true },
    ]);
    expect(receipts.rejected).toEqual(["failed", "none"]);
    expect(
      records(await sealedOrderModelData(), "RejectedReceiptFacts"),
    ).toEqual([{ rowBefore: "failed" }, { rowBefore: "none" }]);
  });

  it("a missing checkout bundle stops the receipt reader", () => {
    expect(() => isReceiptBundle({ status: "missing" })).toThrow(
      'Expected an opened checkout bundle, got "missing".',
    );
  });

  it("pruning keeps both orders through the provider deadline and removes them after it", async () => {
    const facts = records(await sealedOrderModelData(), "RetentionFacts");
    expect(
      facts
        .filter(
          ({ age, deadline }) =>
            age === deadline || age === Number(deadline) + 1,
        )
        .map(({ provider, age, deadline, removed }) => [
          provider,
          Number(age) - Number(deadline),
          removed,
        ]),
    ).toEqual([
      ["stripe", 0, false],
      ["stripe", 1, false],
      ["square", 0, false],
      ["square", 1, true],
    ]);
    const early = records(await earlyBundlePruneData!(), "RetentionFacts");
    expect(
      early
        .filter((fact) => fact.age === fact.deadline)
        .map(({ removed }) => removed),
    ).toEqual([true, false]);
  });

  it("observes one refund after cleanup and no booking or payment row after attendee deletion", async () => {
    const steps = (data: string) =>
      records(data, "ReplayFacts").map(
        ({ answer, bookedRows, bundle, held, paymentRow, refunds }) => [
          answer,
          bookedRows,
          bundle,
          held,
          paymentRow,
          refunds,
        ],
      );
    expect(steps(await sealedOrderModelData())).toEqual([
      ["settled", 0, "opened", 0, false, 0],
      ["retry", 0, "opened", 1, true, 0],
      ["retry", 0, "missing", 1, true, 0],
      ["settled", 0, "missing", 0, true, 1],
      ["settled", 0, "missing", 0, true, 1],
    ]);
    expect(steps(await pendingRefundAckData!())[2]).toEqual([
      "settled",
      0,
      "missing",
      1,
      true,
      0,
    ]);
  });

  it("the lost-order acknowledgement control preserves the alarm", async () => {
    expect(
      (await deliveries(lostOrderAckData!)).filter(({ alarms }) => alarms),
    ).toEqual(
      (await deliveries(sealedOrderModelData))
        .filter(({ alarms }) => alarms)
        .map((delivery) => ({ ...delivery, answer: "settled" })),
    );
  });

  it("a settle rule that splits the results of one row stops the producer", () => {
    expect(() =>
      settledReceiptRowsFrom([
        { row: "failed", wroteReceipt: true },
        { row: "failed", wroteReceipt: false },
      ]),
    ).toThrow("The results that leave a failed row disagree on the receipt.");
  });

  it("a callback answer that the model does not hold stops the producer", async () => {
    const faulty = sealedOrderDataWithFault({
      answerFor: () => ({
        // The table type holds no such answer, so the test forces one in.
        outcome: { kind: "unverifiable" } as never,
        reportsLostOrder: false,
      }),
    });

    await expect(faulty()).rejects.toThrow(
      'The sealed order model holds no answer "unverifiable".',
    );
  });

  it("the receipt-books control books from a receipt with no row and no leg, and changes no delivery without a receipt", async () => {
    const control = await deliveries(receiptBooksData!);
    const noReceipt = (facts: Fields[]) =>
      facts.filter(({ bundle }) => bundle !== "receipt");

    expect(control).toContainEqual(RECEIPT_BOOKING);
    expect(noReceipt(control)).toEqual(
      noReceipt(await deliveries(sealedOrderModelData)),
    );
  });

  it("the settled-alarm control raises the alarm for a refunded session, and changes nothing else", async () => {
    const refunded = (delivery: Fields) =>
      delivery.rowBefore === "failed"
        ? { ...delivery, alarms: true, answer: "unreadable" }
        : delivery;

    expect(goneOnly(await deliveries(settledAlarmData!))).toEqual(
      MISSING.map(refunded),
    );
  });

  it("the missed-alarm control settles an open session quietly, and changes nothing else", async () => {
    const quiet = (delivery: Fields) =>
      delivery.alarms === true
        ? { ...delivery, alarms: false, answer: "settled" }
        : delivery;

    expect(goneOnly(await deliveries(missedAlarmData!))).toEqual(
      MISSING.map(quiet),
    );
  });

  it("the lost-order refund control refunds only the alarmed deliveries", async () => {
    const facts = await deliveries(lostOrderRefundData!);

    expect(facts.filter((delivery) => delivery.refunds === true)).toEqual(
      (await deliveries(sealedOrderModelData))
        .filter((delivery) => delivery.alarms)
        .map((delivery) => ({ ...delivery, refunds: true })),
    );
  });

  it("the recorded-order refund control changes only the quiet ledger-only reply", async () => {
    const clean = await deliveries(sealedOrderModelData);
    expect(await deliveries(recordedOrderRefundData!)).toEqual(
      clean.map((delivery) =>
        delivery.bundle === "gone" &&
        delivery.rowBefore === "none" &&
        delivery.ledgerBefore === "recorded"
          ? { ...delivery, refunds: true }
          : delivery,
      ),
    );
  });

  it("the racing-hold control adds only a rejected receipt beside a reserved row", async () => {
    const data = await racingRejectedReceiptData!();
    expect(records(data, "RejectedReceiptFacts")).toEqual([
      { rowBefore: "failed" },
      { rowBefore: "none" },
      { rowBefore: "reserved" },
    ]);
    expect(records(data, "ReceiptFacts")).toEqual(
      records(await sealedOrderModelData(), "ReceiptFacts"),
    );
  });
});
