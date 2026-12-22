// test-groups: run-alone
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { once } from "#fp";
import type { TlaRecord } from "#scripts/verify-models/data.ts";
import { requireValue } from "#shared/required-value.ts";
import { DAY_MS } from "#shared/time-constants.ts";
import { records } from "#test-utils/tla-data.ts";
import { registeredModel } from "./registered-model.ts";
import { predicate } from "./symbolic-reader.ts";

/** Check the named guard and the choice that the checker sees. A different
 * action can permit the same pair of states. */
const history = (data: string) => {
  const read = predicate(data);
  const start = read("InitialValues");
  const safe = read("Allowed");
  const advance = read("Advance");
  const edge =
    (permitted: boolean) =>
    (name: string, before: TlaRecord, patch: TlaRecord = {}) => {
      const after = { ...before, ...patch };
      expect(safe(before)).toBe(true);
      expect(read(name)(before, after)).toBe(permitted);
      expect(advance(before, after)).toBe(permitted);
      if (permitted) expect(safe(after)).toBe(true);
      return after;
    };
  return {
    expectBlocked: edge(false),
    expectEdge: edge(true),
    read,
    safe,
    start,
  };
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
const failureCutoff = 90 * DAY_MS;
const failed = { ...checkout, row: "failed" };
const booking = { bookings: 1, ledger: "booked", row: "finalized" };
const sale = { ...booking, bundle: "receipt" };
const lost = { ...checkout, ...sale, row: "none" };

const orderHistory = once(async () => {
  const data = await registeredModel("SealedOrder").data();
  return { ...history(data), times: records(data, "RetentionFacts") };
});

it("reserves an open order, then releases it or records one outcome", async () => {
  const { expectBlocked, expectEdge, start } = await orderHistory();
  expect(start(checkout)).toBe(true);
  expect(start({ ...checkout, provider: "square" })).toBe(true);
  expect(start({ ...checkout, ...sale })).toBe(false);
  const reserved = expectEdge("ReserveStep", checkout, { row: "reserved" });
  expectEdge("DeliveryStep", reserved);
  expectEdge("DeliveryStep", reserved, sale);
  expectBlocked("ReserveStep", failed, { row: "reserved" });
  expectEdge("ReleaseReserved", reserved, { row: "none" });
  expectBlocked("ReleaseReserved", failed, { row: "none" });
  const booked = expectEdge("SettleBooked", reserved, booking);
  expectBlocked("SettleBooked", checkout, booking);
  expectEdge("SettleFailed", reserved, { row: "failed" });
  expectBlocked("SettleFailed", checkout, { row: "failed" });
  expectEdge("KeepReceipt", booked, { bundle: "receipt" });
  expectBlocked("KeepReceipt", reserved, { bundle: "receipt" });
});

it("distinguishes a sale, a lost row and a deleted attendee on replay", async () => {
  const { expectBlocked, expectEdge, safe } = await orderHistory();
  const sold = expectEdge("DeliveryStep", checkout, sale);
  expectBlocked("DeliveryStep", { ...checkout, bundle: "receipt" }, sale);
  const missing = expectEdge("LoseBookingRow", sold, { row: "none" });
  expectBlocked("LoseBookingRow", failed, { row: "none" });
  expectEdge("DeliveryStep", missing);
  expectBlocked("DeliveryStep", missing, { row: "finalized" });
  expectEdge("DeleteAttendee", sold, { ledger: "orphaned", row: "none" });
  const booked = { ...checkout, ...booking };
  const legacy = expectEdge("LoseBookingRow", booked, { row: "none" });
  const held = expectEdge("ReserveStep", legacy, { row: "reserved" });
  expectEdge("DeleteAttendee", held, { ledger: "orphaned" });
  expectBlocked("DeleteAttendee", held, { ledger: "orphaned", row: "none" });
  expectBlocked("DeleteAttendee", checkout, { ledger: "orphaned" });
  expect(safe({ ...lost, bookings: 2 })).toBe(false);
  expect(safe({ ...lost, refunds: 1 })).toBe(false);
});

it("keeps the refund claim through cleanup and pays only once", async () => {
  const { expectBlocked, expectEdge } = await orderHistory();
  const claim = { row: "refund_pending" };
  expectBlocked("RefundStep", checkout, claim);
  const first = expectEdge("AdvanceTime", checkout, { age: 2 * DAY_MS });
  const pending = expectEdge("RefundStep", first, claim);
  expectBlocked("RefundStep", { ...first, provider: "square" }, claim);
  expectBlocked("PruneBundle", pending, { bundle: "gone" });
  const old = expectEdge("AdvanceTime", pending, { age: 5 * DAY_MS + 1 });
  const gone = expectEdge("PruneBundle", old, { bundle: "gone" });
  const overdue = expectEdge("AdvanceTime", gone, { age: failureCutoff + 1 });
  expectBlocked("PruneFailure", overdue, { row: "none" });
  expectEdge("RefundStep", gone);
  const returned = expectEdge("RefundStep", gone, {
    ledger: "orphaned",
    refunds: 1,
    row: "failed",
  });
  expectEdge("RefundStep", returned);
  expectBlocked("RefundStep", returned, { refunds: 2 });
});

it("removes a failed payment only after its own cutoff", async () => {
  const { expectBlocked, expectEdge } = await orderHistory();
  const cutoff = expectEdge("AdvanceTime", failed, { age: failureCutoff });
  expectBlocked("PruneFailure", cutoff, { row: "none" });
  const later = expectEdge("AdvanceTime", cutoff, { age: failureCutoff + 1 });
  expectEdge("PruneFailure", later, { row: "none" });
});

it("distinguishes a receipt from a whole order after a refusal expires on the Square clock", async () => {
  const { expectBlocked, expectEdge, start } = await orderHistory();
  const square = { ...checkout, provider: "square" };
  expect(start(square)).toBe(true);
  const hold = expectEdge("ReserveStep", square, { row: "reserved" });
  const refused = expectEdge("SettleFailed", hold, { row: "failed" });
  const old = expectEdge("AdvanceTime", refused, { age: failureCutoff + 1 });
  const open = expectEdge("PruneFailure", old, { row: "none" });
  // Only the clock comes from Square. The abstract callback can still book.
  expectEdge("DeliveryStep", open, sale);
  const kept = expectEdge("KeepReceipt", old, { bundle: "receipt" });
  const receipt = expectEdge("PruneFailure", kept, { row: "none" });
  expectEdge("DeliveryStep", receipt);
  expectBlocked("DeliveryStep", receipt, sale);
});

it("admits only the ages of the selected provider and refuses a deadline prune", async () => {
  const { expectBlocked, expectEdge, read, safe, times } = await orderHistory();
  const prune = read("PruneBundle");
  const tick = read("AdvanceTime");
  for (const { age, provider, deadline, removed } of times) {
    const current = { ...lost, age: Number(age), provider: String(provider) };
    const gone = { ...current, bundle: "gone" };
    expect(safe(current)).toBe(true);
    expect(safe(gone)).toBe(Number(age) > Number(deadline));
    expect(prune(current, gone)).toBe(removed);
    const beginning = { ...current, age: 0 };
    expect(tick(beginning, current)).toBe(Number(age) > 0);
    expect(tick(current, beginning)).toBe(false);
  }
  for (const provider of ["stripe", "square"]) {
    const own = times.filter((row) => row.provider === provider);
    const exclusive = requireValue(
      own.find((row) =>
        times.every((t) => t.provider === provider || t.age !== row.age),
      ),
      `No age belongs only to ${provider}.`,
    );
    const age = Number(exclusive.age);
    const other = {
      ...checkout,
      provider: provider === "stripe" ? "square" : "stripe",
    };
    expectEdge("AdvanceTime", { ...checkout, provider }, { age });
    expect(safe({ ...other, age })).toBe(false);
    expectBlocked("AdvanceTime", other, { age });
  }
  expect(safe({ ...lost, age: -1 })).toBe(false);
});

it("lets Stripe end a live plan but not reopen it, then records its last renewal", async () => {
  const data = await registeredModel("SubscriptionLifecycle").data();
  const { expectBlocked, expectEdge, safe, start } = history(data);
  const live = {
    movesSafe: true,
    paid: 0,
    provider: "active",
    recorded: 0,
    stored: "active",
  };
  expect(start(live)).toBe(true);
  const paid = expectEdge("ProviderStep", live, { paid: 1 });
  expect(start(paid)).toBe(false);
  expectBlocked("ProviderStep", paid, { paid: 0 });
  const ended = { provider: "canceled" };
  expectEdge("ProviderStep", live, { ...ended, paid: 1 });
  const behind = expectEdge("ProviderStep", paid, ended);
  expectBlocked("ProviderStep", behind, { provider: "active" });
  expectEdge("CommandStep", paid, ended);
  expect(safe({ ...behind, stored: "canceled" })).toBe(false);
  expectBlocked("CommandStep", behind, { stored: "canceled" });
  const done = expectEdge("CommandStep", behind, {
    recorded: 1,
    stored: "canceled",
  });
  expectBlocked("ProviderStep", done, { provider: "active" });
  expectEdge("CommandStep", done);
  expectBlocked("CommandStep", done, { recorded: 0, stored: "active" });
});
