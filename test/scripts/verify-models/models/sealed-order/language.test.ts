import { expect } from "@std/expect";
import { join } from "@std/path";
import { it } from "@std/testing/bdd";
import { once } from "#fp";
import { projectRoot } from "#scripts/project-root.ts";
import type { TlaRecord } from "#scripts/verify-models/compiler/data.ts";
import { parseModel } from "#scripts/verify-models/compiler/language.ts";
import { replaceOnce } from "#scripts/verify-models/conformance/suite.ts";
import { bindSealedOrder } from "#scripts/verify-models/models/sealed-order/language.ts";
import {
  compileOrder,
  orderRules,
} from "#scripts/verify-models/models/sealed-order/rules.ts";
import { firstOf } from "#shared/required-value.ts";
import { DAY_MS } from "#shared/time-constants.ts";
import { registeredModel } from "#test/scripts/verify-models/support/registered-model.ts";
import { predicate } from "#test/scripts/verify-models/support/symbolic-reader.ts";

const source = Deno.readTextFileSync(
  join(projectRoot, "verification", "SealedOrder.model"),
);
const inputs = once(async () => {
  const data = await registeredModel("SealedOrder").data();
  return { data, original: predicate(data) };
});

const rewrite = (from: string, to: string, text = source) =>
  parseModel("SealedOrder", replaceOnce(text, from, to));

/** Keep every production observation fixed while the expected rules change. */
const change = async (from: string, to: string, text = source) => {
  const { data } = await inputs();
  const [previous] = firstOf(orderRules(), "No order rules.");
  const [next] = firstOf(
    compileOrder(rewrite(from, to, text)),
    "No changed order rules.",
  );
  return predicate(replaceOnce(data, previous.text, next.text));
};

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

it("changes the start without a change to the delivery observations", async () => {
  const read = await change("Start with the order", "Start with a receipt");
  const start = read("InitialValues");
  expect(start(checkout)).toBe(false);
  expect(start({ ...checkout, bundle: "receipt" })).toBe(true);
});

const invalid: readonly [string, string, RegExp][] = [
  [
    "Cover the order, a receipt",
    "Cover a receipt, a receipt",
    /Delivery bundles must contain distinct values/,
  ],
  [
    "Cover no row, a reservation",
    "Cover a failed row, a reservation",
    /Delivery rows must contain distinct values/,
  ],
  [
    "Cover an empty ledger",
    "Cover an ownerless payment",
    /Delivery ledgers must contain distinct values/,
  ],
  [
    "exclude a reservation and a refund claim",
    "exclude a reservation and a reservation",
    /Receipt exclusions must contain distinct values/,
  ],
  [
    "exactly a final row and a failed row",
    "exactly a final row and a final row",
    /Settlement rows must contain distinct values/,
  ],
  [
    "must cover no row",
    "must cover a failed row",
    /Rejection rows must contain distinct values/,
  ],
  [
    "other than a final row",
    "other than no row",
    /Rejection rows must contain distinct values/,
  ],
  [
    "a stale delivery for a reservation",
    "a stale delivery for a refund claim",
    /stale delivery must name a required row/,
  ],
  ["On attempt one", "On attempt two", /first refund attempt/],
  ["On attempt four", "On attempt three", /last refund attempt/],
  [
    "Cover attempts one to four",
    "Cover attempts one to three",
    /last refund attempt/,
  ],
  [
    "For a lost bundle check the missing order reply",
    "For the order check the missing order reply",
    /Delivery reply bundles must contain distinct values/,
  ],
];

for (const [from, to, error] of invalid) {
  it(`rejects an inconsistent declaration: ${to}`, () => {
    expect(() => bindSealedOrder(rewrite(from, to))).toThrow(error);
  });
}

for (const title of [
  "Every delivery",
  "Missing order reply",
  "Whole order reply",
  "Receipt reply",
  "Every refund attempt",
]) {
  it(`rejects ${title} as a state invariant`, () => {
    expect(() =>
      bindSealedOrder(rewrite(`Law: ${title}`, `Invariant: ${title}`)),
    ).toThrow(`unknown Invariant: ${title}`);
  });
}

it("checks the refusal limit against the selected range, not the full vocabulary", async () => {
  const shorter = source
    .replace("one to four", "one to three")
    .replace("On attempt four", "On attempt three");
  const through = "through attempt two";
  expect(() =>
    bindSealedOrder(rewrite(through, "through attempt four", shorter)),
  ).toThrow(/refusal must end within the refund attempts/);
  const read = await change(through, "through attempt three", shorter);
  expect(read("InitialValues")({ ...checkout, safe: false })).toBe(true);
});

const missing: readonly [string, string][] = [
  ["through attempt two", "through attempt three"],
  ["a stale delivery for a reservation", "a stale delivery for no row"],
  ["a Stripe sample", "a Square sample"],
  [
    "On later attempts require a lost bundle",
    "On later attempts require the order",
  ],
  [
    "Between those attempts require a refund claim",
    "Between those attempts require a reservation",
  ],
  ["one millisecond later", "two milliseconds later"],
  ["exactly a final row", "exactly no row"],
  ["must cover no row", "must cover a reservation"],
];

for (const [from, to] of missing) {
  it(`keeps an unsafe start when the samples do not cover "${to}"`, async () => {
    const { original } = await inputs();
    expect(original("InitialValues")(checkout)).toBe(true);
    const read = await change(from, to);
    const start = read("InitialValues");
    expect(start(checkout)).toBe(false);
    expect(start({ ...checkout, safe: false })).toBe(true);
  });
}

it("changes both the reservation guard and its result", async () => {
  const read = await change(
    "Reserve the order with no row as reserved",
    "Reserve a receipt with no row as failed",
  );
  const receipt = { ...checkout, bundle: "receipt" };
  const reserve = read("ReserveStep");
  expect(reserve(checkout, { ...checkout, row: "failed" })).toBe(false);
  expect(reserve(receipt, { ...receipt, row: "reserved" })).toBe(false);
  expect(reserve(receipt, { ...receipt, row: "failed" })).toBe(true);
});

it("uses the deadline comparison for a lost bundle", async () => {
  const read = await change("after every deadline", "at every deadline");
  const safe = read("Allowed");
  const gone = { ...checkout, bundle: "gone" };
  expect(safe({ ...gone, age: 4 * DAY_MS })).toBe(true);
  expect(safe({ ...gone, age: 5 * DAY_MS + 1 })).toBe(false);
});

const receipt = { ...checkout, bundle: "receipt" };
const sold = { ...receipt, bookings: 1, ledger: "booked", row: "finalized" };
const booked = { ...sold, bundle: "order", row: "none" };
const reserved = { ...checkout, row: "reserved" };
const first = { ...checkout, age: 2 * DAY_MS };
const claim = { ...first, row: "refund_pending" };
const late = { ...checkout, age: 5 * DAY_MS + 1 };
const lost = { ...late, bundle: "gone" };
const pending = { ...lost, row: "refund_pending" };
const paid = { ...lost, ledger: "orphaned", refunds: 1, row: "failed" };

it("limits both starts and safe states to the named clocks", async () => {
  const read = await change("Stripe and Square", "Square only");
  for (const name of ["InitialValues", "Allowed"]) {
    expect(read(name)(checkout)).toBe(false);
    expect(read(name)({ ...checkout, provider: "square" })).toBe(true);
  }
});

it("uses the same count range for places and requests", async () => {
  const { original } = await inputs();
  const read = await change("zero or one", "zero to two");
  for (const state of [
    { ...paid, refunds: 2 },
    { ...checkout, bookings: 2, ledger: "orphaned" },
  ]) {
    expect(original("Allowed")(state)).toBe(false);
    expect(read("Allowed")(state)).toBe(true);
  }
});

it("changes the receipt exclusion without a change to other bundles", async () => {
  const read = await change("exclude a reservation", "exclude no row");
  const allowed = read("Allowed");
  expect(allowed(receipt)).toBe(false);
  expect(allowed(checkout)).toBe(true);
  expect(allowed({ ...receipt, row: "reserved" })).toBe(true);
});

it("takes the delivery records from the named side but still counts the observed place", async () => {
  const read = await change(
    "ledger and row from the observed result",
    "ledger and row from the observed source",
  );
  const deliver = read("DeliveryStep");
  expect(deliver(checkout, sold)).toBe(false);
  expect(deliver(checkout, checkout)).toBe(false);
  expect(deliver(checkout, { ...checkout, bookings: 1 })).toBe(true);
});

it("changes the refund clock but keeps the age and payment row guards", async () => {
  const read = await change(
    "Require the Stripe clock",
    "Require the Square clock",
  );
  const refund = read("RefundStep");
  const square = { ...first, provider: "square" };
  const result = { ...claim, provider: "square" };
  expect(refund(first, claim)).toBe(false);
  expect(refund(square, result)).toBe(true);
  expect(refund({ ...square, age: 0 }, { ...result, age: 0 })).toBe(false);
  expect(refund(result, result)).toBe(false);
});

it("takes the refund request total from the selected record, not the ledger", async () => {
  const read = await change(
    "refund request total and row from the observed result",
    "refund request total and row from the observed source",
  );
  const refund = read("RefundStep");
  const sourceRow = { ...paid, row: pending.row };
  expect(refund(pending, paid)).toBe(false);
  expect(refund(pending, sourceRow)).toBe(false);
  expect(refund(pending, { ...sourceRow, refunds: 0 })).toBe(true);
  expect(refund(paid, paid)).toBe(true);
});

it("uses the selected cleanup observation, not just the age", async () => {
  const read = await change(
    "Require bundle removal at",
    "Require failure removal at",
  );
  const prune = read("PruneBundle");
  const age = 90 * DAY_MS + 1;
  expect(prune(late, lost)).toBe(false);
  expect(prune({ ...late, age }, { ...lost, age })).toBe(true);
});

type LawChange = readonly [
  from: string,
  to: string,
  before: TlaRecord,
  after: TlaRecord,
];

/** A failed law must change the verdict, not hide the observed successor. */
const checkLaws = (action: string, changes: readonly LawChange[]) => {
  for (const [from, to, before, after] of changes) {
    it(`${action} rejects "${to}" from ${before.bundle} with row ${before.row}`, async () => {
      const { original } = await inputs();
      expect(original(action)(before, after)).toBe(true);
      const read = await change(from, to);
      const step = read(action);
      expect(step(before, after)).toBe(false);
      expect(step(before, { ...after, safe: false })).toBe(true);
    });
  }
};

checkLaws("DeliveryStep", [
  ["a correct ticket link", "an incorrect ticket link", checkout, sold],
  [
    "zero entries outside the sale",
    "two entries outside the sale",
    checkout,
    sold,
  ],
  ["Otherwise require no alarm", "Otherwise require an alarm", checkout, sold],
  [
    "a reservation that is current",
    "a reservation that is stale",
    reserved,
    reserved,
  ],
  ["a new sale expect booked", "a new sale expect settled", checkout, sold],
  ["a row that is not failed", "a row that is failed", checkout, sold],
  [
    "For a replay keep the ledger with the same ticket",
    "For a replay keep the ledger with a different ticket",
    booked,
    sold,
  ],
  [
    "On replay with a live ticket expect booked",
    "On replay with a live ticket expect settled",
    booked,
    sold,
  ],
  [
    "For other receipt rows expect settled",
    "For other receipt rows expect booked",
    receipt,
    receipt,
  ],
  ["For a final row expect booked", "For a final row expect held", sold, sold],
  [
    "row with the same ticket and zero extra places",
    "row with the same ticket and one extra place",
    receipt,
    receipt,
  ],
  [
    "exactly for the answer unreadable",
    "exactly for the answer held",
    lost,
    lost,
  ],
  ["unreadable for the rest", "settled for the rest", lost, lost],
  ["If the ledger is not", "If the ledger is", lost, lost],
]);

checkLaws("RefundStep", [
  ["one subscription plan", "two subscription plans", first, claim],
  [
    "On cancellation refusal expect retry",
    "On cancellation refusal expect settled",
    first,
    claim,
  ],
  ["and one held claim", "and zero held claims", pending, pending],
  ["must each be zero", "must each be one", first, claim],
  ["a total refund of 0 pence", "a total refund of 600 pence", first, claim],
  ["unless cancellation failed", "unless cancellation succeeded", first, claim],
  [
    "Otherwise expect settled, a failed row",
    "Otherwise expect retry, a failed row",
    pending,
    paid,
  ],
  ["must each be one", "must each be two", paid, paid],
  ["a total refund of 600 pence", "a total refund of 900 pence", pending, paid],
  ["a total refund of 600 pence", "a total refund of 900 pence", paid, paid],
]);
