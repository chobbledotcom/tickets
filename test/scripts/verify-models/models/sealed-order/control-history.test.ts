import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import type { TlaRecord } from "#scripts/verify-models/compiler/data.ts";
import { racingRejectedReceiptData } from "#scripts/verify-models/models/sealed-order/model.ts";
import { factControls } from "#test/scripts/verify-models/support/control-history.ts";
import { registeredModel } from "#test/scripts/verify-models/support/registered-model.ts";
import { predicate } from "#test/scripts/verify-models/support/symbolic-reader.ts";
import { records } from "#test/scripts/verify-models/support/tla-data.ts";

const expectChange = factControls(
  "SealedOrder",
  [
    "DeliveryFacts",
    "RefundFacts",
    "ReceiptFacts",
    "RejectedReceiptFacts",
    "RetentionFacts",
  ],
  ["BundleStates", "LedgerStates", "RowStates"],
);

const source =
  (bundle: string, row: string, ledger: string) => (fact: TlaRecord) =>
    fact.bundle === bundle &&
    fact.rowBefore === row &&
    fact.ledgerBefore === ledger;
const lost = source("gone", "none", "unrecorded");
const replay = source("order", "none", "booked");
const deliveries: readonly (readonly [
  name: string,
  match: (row: TlaRecord) => boolean,
  patch: TlaRecord | null,
])[] = [
  [
    "a booking made from a receipt",
    source("receipt", "none", "unrecorded"),
    {
      answer: "booked",
      ledgerAfter: "booked",
      rowAfter: "finalized",
      ticketDelta: 1,
    },
  ],
  [
    "a lost-order alarm for a settled session",
    source("gone", "failed", "unrecorded"),
    { alarms: true, answer: "unreadable" },
  ],
  [
    "a lost order that raises no alarm",
    lost,
    { alarms: false, answer: "settled" },
  ],
  ["a refund of a lost order", lost, { refunds: 1 }],
  [
    "a refund of a settled session with no order",
    source("gone", "none", "booked"),
    { refunds: 1 },
  ],
  [
    "an acknowledgement of a lost order with an alarm",
    lost,
    { answer: "settled" },
  ],
  [
    "a payment in another group on receipt replay",
    source("receipt", "finalized", "booked"),
    { otherLegs: 1 },
  ],
  ["a duplicate ticket after row loss", replay, { ticketDelta: 1 }],
  ["a refund of a live ticket after row loss", replay, { refunds: 1 }],
  ["a missing replay edge", replay, null],
];

for (const [name, match, patch] of deliveries) {
  it(`changes one delivery: ${name}`, async () => {
    await expectChange(
      name,
      "DeliveryFacts",
      { match, patch },
      patch === null ? "initial" : "step",
    );
  });
}

it("rejects an unknown receipt row at the start, but leaves a racing hold for the step check", async () => {
  const racing = await racingRejectedReceiptData();
  const unknown = racing.replace(
    '[rowBefore |-> "reserved"]',
    '[rowBefore |-> "unknown"]',
  );
  expect(records(unknown, "RejectedReceiptFacts")).toEqual([
    { rowBefore: "failed" },
    { rowBefore: "none" },
    { rowBefore: "unknown" },
  ]);
  const checkout = {
    age: 0,
    bookings: 0,
    bundle: "order",
    ledger: "unrecorded",
    provider: "stripe",
    refunds: 0,
    row: "none",
    safe: true,
  };
  expect(predicate(racing)("InitialValues")(checkout)).toBe(true);
  const read = predicate(unknown);
  const unsafe = { ...checkout, safe: false };
  expect(read("InitialValues")(checkout)).toBe(false);
  expect(read("InitialValues")(unsafe)).toBe(true);
  expect(read("Allowed")(unsafe)).toBe(false);
});

it("changes only one cleanup, unfinished refund or rejected receipt fact", async () => {
  expect(registeredModel("SealedOrder").controls).toHaveLength(
    deliveries.length + 5,
  );
  await expectChange("cleanup at the Stripe retry deadline", "RetentionFacts", {
    match: (fact) => fact.provider === "stripe" && fact.age === fact.deadline,
    patch: { removed: true },
  });
  await expectChange("cleanup at the failed payment cutoff", "RetentionFacts", {
    match: (fact) => fact.provider === "stripe" && fact.age === 7_776_000_000,
    patch: { removedFailure: true },
  });
  await expectChange(
    "a rejected charge receipt over a booked ticket",
    "RejectedReceiptFacts",
    { append: { rowBefore: "finalized" } },
    "initial",
  );
  await expectChange(
    "an acknowledgement of an unfinished refund",
    "RefundFacts",
    {
      match: (fact) => fact.pass === 2,
      patch: { answer: "settled" },
    },
  );
  await expectChange(
    "a rejected charge receipt beside a racing hold",
    "RejectedReceiptFacts",
    { append: { rowBefore: "reserved" } },
  );
});
