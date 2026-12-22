import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { once } from "#fp";
import { parseModel } from "#scripts/verify-models/language.ts";
import {
  compileOrder,
  orderRules,
} from "#scripts/verify-models/sealed-order-rules.ts";
import { firstOf } from "#shared/required-value.ts";
import { DAY_MS } from "#shared/time-constants.ts";
import { registeredModel } from "./registered-model.ts";
import { predicate } from "./symbolic-reader.ts";

const inputs = once(async () => ({
  data: await registeredModel("SealedOrder").data(),
  source: Deno.readTextFileSync(
    new URL("../../../verification/SealedOrder.model", import.meta.url),
  ),
}));

/** Keep every production observation fixed while the expected rules change. */
const change = async (from: string, to: string) => {
  const { data, source } = await inputs();
  const model = parseModel("SealedOrder", source.replace(from, to));
  const [previous] = firstOf(orderRules, "No order rules.");
  const [next] = firstOf(compileOrder(model), "No changed order rules.");
  return predicate(data.replace(previous.text, () => next.text));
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

it("fails the initial verdict if the required refund refusals change", async () => {
  const read = await change("through attempt two", "through attempt three");
  const start = read("InitialValues");
  expect(start(checkout)).toBe(false);
  expect(start({ ...checkout, safe: false })).toBe(true);
});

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

it("rejects a real receipt reply if the expected answer changes", async () => {
  const read = await change(
    "For other receipt rows expect settled",
    "For other receipt rows expect booked",
  );
  const receipt = { ...checkout, bundle: "receipt" };
  const deliver = read("DeliveryStep");
  expect(deliver(receipt, receipt)).toBe(false);
  expect(deliver(receipt, { ...receipt, safe: false })).toBe(true);
});

it("checks both the completed refund and its replay against the stated amount", async () => {
  const read = await change("return 600 pence", "return 900 pence");
  const pending = {
    ...checkout,
    age: 5 * DAY_MS + 1,
    bundle: "gone",
    row: "refund_pending",
  };
  const paid = { ...pending, ledger: "orphaned", refunds: 1, row: "failed" };
  const refund = read("RefundStep");
  for (const before of [pending, paid]) {
    expect(refund(before, paid)).toBe(false);
    expect(refund(before, { ...paid, safe: false })).toBe(true);
  }
});
