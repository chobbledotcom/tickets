import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  answerOf,
  observeDeliveries,
  observeTicketHistory,
} from "#scripts/verify-models/sealed-order-deliveries.ts";
import {
  isReceiptBundle,
  observeSealedOrder,
} from "#scripts/verify-models/sealed-order-observed.ts";
import {
  observeReceipts,
  settledReceiptRowsFrom,
} from "#scripts/verify-models/sealed-order-receipts.ts";
import { observeRefunds } from "#scripts/verify-models/sealed-order-replay.ts";
import {
  CHECKOUT_BUNDLE_RETENTION_MS,
  PRUNE_PAYMENTS_RETENTION_MS,
} from "#shared/limits.ts";
import { DAY_MS } from "#shared/time-constants.ts";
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
  duplicateTicketData,
  liveRefundData,
  missingReplayData,
] = controls.map((control) => control.data);

const deliveries = async (data = sealedOrderModelData) =>
  records(await data(), "DeliveryFacts");

type Fields = Record<string, string | number | boolean>;
const liveReplay = (f: Fields) =>
  f.bundle === "order" && f.ledgerBefore === "booked" && f.rowBefore === "none";

/** The three durable outcomes have different legal payment rows. A live
 * reservation has no receipt and can be fresh or stale. */
const expectedSources = () =>
  ["unrecorded", "booked", "orphaned"].flatMap((ledger) => {
    const final = ledger === "booked" ? "finalized" : "failed";
    return ["order", "receipt", "gone"].flatMap((bundle) => {
      const rows = [
        ["none", false],
        [final, false],
      ];
      const held =
        bundle === "receipt"
          ? []
          : [
              ["reserved", true],
              ["reserved", false],
            ];
      return [...rows, ...held].map(([row, stale]) =>
        JSON.stringify([bundle, ledger, row, stale]),
      );
    });
  });

const unchanged = {
  alarms: false,
  linked: true,
  preserved: true,
  refunds: 0,
  ticketDelta: 0,
};

describe("sealed checkout replay evidence", () => {
  it("keeps the clock active through the prune between refund attempts", async () => {
    const cleanup = CHECKOUT_BUNDLE_RETENTION_MS + 1;
    expect((await observeRefunds()).map((f) => [f.age, f.bundle])).toEqual([
      [2 * DAY_MS, "order"],
      [cleanup, "gone"],
      [cleanup, "gone"],
      [cleanup, "gone"],
    ]);
  });

  it("covers each permitted source once, before and after projection", async () => {
    const data = await sealedOrderModelData();
    expect(members(data, "BundleStates")).toEqual(["order", "receipt", "gone"]);
    expect(members(data, "RowStates")).toEqual([
      "none",
      "reserved",
      "finalized",
      "failed",
      "refund_pending",
    ]);
    expect(members(data, "LedgerStates").toSorted()).toEqual([
      "booked",
      "orphaned",
      "unrecorded",
    ]);
    for (const facts of [
      await observeDeliveries(),
      records(data, "DeliveryFacts"),
    ]) {
      const keys = facts.map(({ bundle, ledgerBefore, rowBefore, stale }) =>
        JSON.stringify([bundle, ledgerBefore, rowBefore, stale]),
      );
      expect(keys.toSorted()).toEqual(expectedSources().toSorted());
    }
  });

  it("books once, replays after a price edit, then keeps only the sale after an attendee delete", async () => {
    const history = await observeTicketHistory();
    expect(history).toEqual([
      {
        ...unchanged,
        answer: "booked",
        bundle: "order",
        bundleAfter: "receipt",
        ledgerAfter: "booked",
        ledgerBefore: "unrecorded",
        preserved: false,
        rowAfter: "finalized",
        rowBefore: "none",
        stale: false,
        ticketDelta: 1,
      },
      {
        ...unchanged,
        answer: "booked",
        bundle: "receipt",
        bundleAfter: "receipt",
        ledgerAfter: "booked",
        ledgerBefore: "booked",
        rowAfter: "finalized",
        rowBefore: "finalized",
        stale: false,
      },
      {
        ...unchanged,
        answer: "settled",
        bundle: "receipt",
        bundleAfter: "receipt",
        ledgerAfter: "orphaned",
        ledgerBefore: "orphaned",
        rowAfter: "none",
        rowBefore: "none",
        stale: false,
      },
    ]);
  });

  it("heals a live sale at the old price and acknowledges a deleted ticket without a new sale", async () => {
    const facts = await deliveries();
    expect(facts.filter(liveReplay)).toEqual([
      {
        ...unchanged,
        answer: "booked",
        bundle: "order",
        bundleAfter: "receipt",
        ledgerAfter: "booked",
        ledgerBefore: "booked",
        rowAfter: "finalized",
        rowBefore: "none",
        stale: false,
      },
    ]);
    const orphan = facts.find(
      (f) =>
        f.bundle === "order" &&
        f.ledgerBefore === "orphaned" &&
        f.rowBefore === "none",
    );
    expect(orphan).toMatchObject({
      ...unchanged,
      answer: "settled",
      ledgerAfter: "orphaned",
      rowAfter: "failed",
    });
    expect(facts.filter((f) => f.refunds !== 0 || f.linked !== true)).toEqual(
      [],
    );
    expect(
      facts
        .filter((f) => f.ticketDelta !== 0)
        .map((f) => [
          f.bundle,
          f.ledgerBefore,
          f.rowBefore,
          f.stale,
          f.ticketDelta,
        ]),
    ).toEqual([
      ["order", "unrecorded", "none", false, 1],
      ["order", "unrecorded", "reserved", true, 1],
    ]);
  });

  it("holds through the stale limit and only alarms for an unclaimed missing order", async () => {
    expect((await observeSealedOrder()).reservationClaims).toEqual([
      true,
      true,
      false,
    ]);
    const facts = await deliveries();
    expect(
      facts
        .filter((f) => f.alarms)
        .map((f) => [f.answer, f.bundle, f.rowBefore, f.ledgerBefore, f.stale]),
    ).toEqual([
      ["unreadable", "gone", "none", "unrecorded", false],
      ["unreadable", "gone", "reserved", "unrecorded", true],
    ]);
  });

  it("preserves the full source on a held callback or an order that cannot book", async () => {
    const facts = await deliveries();
    for (const f of facts) {
      const held = f.rowBefore === "reserved" && !f.stale;
      if (held && (f.bundle === "order" || f.ledgerBefore === "unrecorded")) {
        expect(f).toMatchObject({ ...unchanged, answer: "held" });
      }
      if (held || f.bundle !== "order") {
        expect(f).toMatchObject({
          bundleAfter: f.bundle,
          ledgerAfter: f.ledgerBefore,
          preserved: true,
          rowAfter: f.rowBefore,
          ticketDelta: 0,
        });
      }
    }
  });

  it("acknowledges a receipt without a payment row for every ledger state", async () => {
    const receipts = (await deliveries()).filter(
      (f) => f.bundle === "receipt" && f.rowBefore === "none",
    );
    expect(receipts.map((f) => f.ledgerBefore).toSorted()).toEqual([
      "booked",
      "orphaned",
      "unrecorded",
    ]);
    for (const f of receipts) {
      expect(f).toMatchObject({ ...unchanged, answer: "settled" });
    }
  });

  it("writes receipts only where each writer can stop use of the buyer details", async () => {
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
    const clean = await sealedOrderModelData();
    expect(records(clean, "ReceiptFacts")).toEqual([
      { rowBefore: "finalized" },
      { rowBefore: "failed" },
    ]);
    expect(records(clean, "RejectedReceiptFacts")).toEqual([
      { rowBefore: "failed" },
      { rowBefore: "none" },
    ]);
  });

  it("rejects missing input, unknown answers and contradictory receipt writes", () => {
    expect(() => isReceiptBundle({ status: "missing" })).toThrow(
      'Expected an opened checkout bundle, got "missing".',
    );
    expect(() => answerOf("unverifiable")).toThrow(
      'The sealed order model holds no answer "unverifiable".',
    );
    expect(() =>
      settledReceiptRowsFrom([
        { row: "failed", wroteReceipt: true },
        { row: "failed", wroteReceipt: false },
      ]),
    ).toThrow("The results that leave a failed row disagree on the receipt.");
  });

  it("keeps both orders through the provider deadline and respects the separate payment cutoff", async () => {
    const facts = records(await sealedOrderModelData(), "RetentionFacts");
    expect(
      facts
        .filter(
          ({ age, deadline }) => Math.abs(Number(age) - Number(deadline)) <= 1,
        )
        .map(({ provider, age, deadline, removed }) => [
          provider,
          Number(age) - Number(deadline),
          removed,
        ]),
    ).toEqual([
      ["stripe", -1, false],
      ["stripe", 0, false],
      ["stripe", 1, false],
      ["square", -1, false],
      ["square", 0, false],
      ["square", 1, true],
    ]);
    for (const fact of facts) {
      expect(fact.removedFailure).toBe(
        Number(fact.age) > PRUNE_PAYMENTS_RETENTION_MS,
      );
    }
    const early = records(await earlyBundlePruneData!(), "RetentionFacts");
    expect(
      early.filter((f) => f.age === f.deadline).map((f) => f.removed),
    ).toEqual([true, false]);
  });

  it("retries the held refund across cleanup, returns 600 pence and does not send again", async () => {
    const facts = records(await sealedOrderModelData(), "RefundFacts");
    expect(
      facts.map((f) => [
        f.pass,
        f.bundle,
        f.rowBefore,
        f.answer,
        f.rowAfter,
        f.held,
        f.refundsBefore,
        f.refundsAfter,
        f.returned,
        f.refundLegs,
        f.refundCash,
      ]),
    ).toEqual([
      [1, "order", "none", "retry", "refund_pending", 1, 0, 0, 0, 0, 0],
      [
        2,
        "gone",
        "refund_pending",
        "retry",
        "refund_pending",
        1,
        0,
        0,
        0,
        0,
        0,
      ],
      [3, "gone", "refund_pending", "settled", "failed", 0, 0, 1, 600, 1, 600],
      [4, "gone", "failed", "settled", "failed", 0, 1, 1, 600, 1, 600],
    ]);
    for (const f of facts) {
      expect(f).toMatchObject({
        alarms: false,
        bundleAfter: f.bundle,
        paymentLegs: f.refundsAfter,
        places: 0,
        plans: 1,
        referenceMatches: f.answer === "settled",
      });
    }
    expect(records(await pendingRefundAckData!(), "RefundFacts")[1]).toEqual({
      ...facts[1],
      answer: "settled",
    });
  });

  it("exposes the extra place and the actual provider request before projection", async () => {
    const clean = await deliveries();
    const replay = clean.filter(liveReplay);
    expect(replay).toHaveLength(1);
    expect((await deliveries(duplicateTicketData)).filter(liveReplay)).toEqual([
      { ...replay[0], ticketDelta: 1 },
    ]);
    expect((await deliveries(liveRefundData)).filter(liveReplay)).toEqual([
      { ...replay[0], refunds: 1 },
    ]);
    expect(await deliveries(missingReplayData)).toEqual(
      clean.filter((f) => !liveReplay(f)),
    );
  });

  it("corrupts the selected receipt, alarm and refund effects only", async () => {
    const clean = await deliveries();
    const altered = async (
      data: () => Promise<string>,
      match: (fact: Fields) => boolean,
      changes: Fields,
    ) => {
      expect(await deliveries(data)).toEqual(
        clean.map((fact) => (match(fact) ? { ...fact, ...changes } : fact)),
      );
    };
    await altered(
      receiptBooksData!,
      (f) =>
        f.bundle === "receipt" &&
        f.rowBefore === "none" &&
        f.ledgerBefore === "unrecorded",
      {
        answer: "booked",
        ledgerAfter: "booked",
        rowAfter: "finalized",
        ticketDelta: 1,
      },
    );
    const missing = (f: Fields) =>
      f.bundle === "gone" && f.ledgerBefore === "unrecorded";
    await altered(
      settledAlarmData!,
      (f) => missing(f) && f.rowBefore === "failed",
      {
        alarms: true,
        answer: "unreadable",
      },
    );
    const lost = (f: Fields) => f.alarms === true;
    await altered(
      missedAlarmData!,
      (f) => missing(f) && f.rowBefore === "none",
      {
        alarms: false,
        answer: "settled",
      },
    );
    await altered(lostOrderRefundData!, lost, { refunds: 1 });
    await altered(lostOrderAckData!, lost, { answer: "settled" });
    await altered(
      recordedOrderRefundData!,
      (f) =>
        f.bundle === "gone" &&
        f.rowBefore === "none" &&
        f.ledgerBefore === "booked",
      { refunds: 1 },
    );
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
