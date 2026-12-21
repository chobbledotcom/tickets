// test-groups: run-alone
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { members, records } from "#test-utils/tla-data.ts";
import { registeredModel } from "./registered-model.ts";
import { predicate } from "./symbolic-reader.ts";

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

it("joins a real sale to row loss and replay, and refuses a deadline prune", async () => {
  const data = await registeredModel("SealedOrder").data();
  const tables = [
    "DeliveryFacts",
    "RefundFacts",
    "RetentionFacts",
    "ReceiptFacts",
    "RejectedReceiptFacts",
  ];
  const sets = ["BundleStates", "LedgerStates", "RowStates"];
  const read = predicate(
    data,
    Object.fromEntries(tables.map((name) => [name, records(data, name)])),
    Object.fromEntries(sets.map((name) => [name, members(data, name)])),
  );
  const start = read("InitialValues");
  const advance = read("Advance");
  const safe = read("Allowed");
  const sale = {
    ...checkout,
    bookings: 1,
    bundle: "receipt",
    ledger: "booked",
    row: "finalized",
  };
  const lost = { ...sale, row: "none" };
  expect(start(checkout)).toBe(true);
  expect(start({ ...checkout, provider: "square" })).toBe(true);
  expect(start(sale)).toBe(false);
  expect(advance(checkout, sale)).toBe(true);
  expect(advance(sale, lost)).toBe(true);
  expect(advance(lost, lost)).toBe(true);
  expect(advance(lost, sale)).toBe(false);
  expect(safe(lost)).toBe(true);
  expect(safe({ ...lost, bookings: 2 })).toBe(false);
  expect(safe({ ...lost, refunds: 1 })).toBe(false);
  const times = records(data, "RetentionFacts");
  for (const { age, provider, deadline, removed } of times) {
    const current = { ...lost, age: Number(age), provider: String(provider) };
    const gone = { ...current, bundle: "gone" };
    expect(safe(current)).toBe(true);
    expect(safe(gone)).toBe(Number(age) > Number(deadline));
    expect(read("PruneBundle")(current, gone)).toBe(removed);
    const beginning = { ...current, age: 0 };
    expect(read("AdvanceTime")(beginning, current)).toBe(Number(age) > 0);
    expect(read("AdvanceTime")(current, beginning)).toBe(false);
  }
  expect(safe({ ...lost, age: -1 })).toBe(false);
});

it("admits a refused invoice read after cancellation and joins the next check to the unpaid ledger gap", async () => {
  const data = await registeredModel("SubscriptionLifecycle").data();
  const read = predicate(
    data,
    { Moves: records(data, "Moves") },
    { Statuses: members(data, "Statuses") },
  );
  const start = {
    movesSafe: true,
    paid: 0,
    provider: "active",
    recorded: 0,
    stored: "active",
  };
  const paid = { ...start, paid: 1 };
  const behind = { ...paid, provider: "canceled" };
  const done = { ...behind, recorded: 1, stored: "canceled" };
  const safe = read("Allowed");
  const command = read("CommandStep");
  expect(read("InitialValues")(start)).toBe(true);
  expect(read("ProviderStep")(start, paid)).toBe(true);
  expect(command(paid, behind)).toBe(true);
  expect(safe(behind)).toBe(true);
  expect(safe({ ...behind, stored: "canceled" })).toBe(false);
  expect(command(behind, done)).toBe(true);
  expect(safe(done)).toBe(true);
  expect(command(done, behind)).toBe(false);
  expect(read("ProviderStep")(done, paid)).toBe(false);
});
