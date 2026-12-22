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
  const expectEdge = (name: string, before: TlaRecord, after: TlaRecord) => {
    expect(safe(before)).toBe(true);
    expect(read(name)(before, after)).toBe(true);
    expect(advance(before, after)).toBe(true);
    expect(safe(after)).toBe(true);
  };
  const expectBlocked = (name: string, before: TlaRecord, after: TlaRecord) => {
    expect(safe(before)).toBe(true);
    expect(read(name)(before, after)).toBe(false);
    expect(advance(before, after)).toBe(false);
  };
  return { expectBlocked, expectEdge, read, safe, start };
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
const reserved = { ...checkout, row: "reserved" };
const failed = { ...checkout, row: "failed" };
const booked = { ...checkout, bookings: 1, ledger: "booked", row: "finalized" };
const sale = { ...booked, bundle: "receipt" };
const lost = { ...sale, row: "none" };

const orderHistory = once(async () => {
  const data = await registeredModel("SealedOrder").data();
  return { ...history(data), times: records(data, "RetentionFacts") };
});

it("reserves an open order, then releases it or records one outcome", async () => {
  const { expectBlocked, expectEdge, start } = await orderHistory();
  expect(start(checkout)).toBe(true);
  expect(start({ ...checkout, provider: "square" })).toBe(true);
  expect(start(sale)).toBe(false);
  expectEdge("ReserveStep", checkout, reserved);
  expectEdge("DeliveryStep", reserved, reserved);
  expectEdge("DeliveryStep", reserved, sale);
  expectBlocked("ReserveStep", failed, reserved);
  expectEdge("ReleaseReserved", reserved, checkout);
  expectBlocked("ReleaseReserved", failed, checkout);
  expectEdge("SettleBooked", reserved, booked);
  expectBlocked("SettleBooked", checkout, booked);
  expectEdge("SettleFailed", reserved, failed);
  expectBlocked("SettleFailed", checkout, failed);
  expectEdge("KeepReceipt", booked, sale);
  expectBlocked("KeepReceipt", reserved, { ...reserved, bundle: "receipt" });
});

it("distinguishes a sale, a lost row and a deleted attendee on replay", async () => {
  const { expectBlocked, expectEdge, safe } = await orderHistory();
  expectEdge("DeliveryStep", checkout, sale);
  expectBlocked("DeliveryStep", { ...checkout, bundle: "receipt" }, sale);
  expectEdge("LoseBookingRow", sale, lost);
  expectBlocked("LoseBookingRow", failed, checkout);
  expectEdge("DeliveryStep", lost, lost);
  expectBlocked("DeliveryStep", lost, sale);
  expectEdge("DeleteAttendee", sale, { ...lost, ledger: "orphaned" });
  const legacy = { ...booked, row: "none" };
  const held = { ...legacy, row: "reserved" };
  const deleted = { ...held, ledger: "orphaned" };
  expectEdge("LoseBookingRow", booked, legacy);
  expectEdge("ReserveStep", legacy, held);
  expectEdge("DeleteAttendee", held, deleted);
  expectBlocked("DeleteAttendee", held, { ...deleted, row: "none" });
  expectBlocked("DeleteAttendee", checkout, {
    ...checkout,
    ledger: "orphaned",
  });
  expect(safe({ ...lost, bookings: 2 })).toBe(false);
  expect(safe({ ...lost, refunds: 1 })).toBe(false);
});

it("keeps the refund claim through cleanup and pays only once", async () => {
  const { expectBlocked, expectEdge } = await orderHistory();
  const first = { ...checkout, age: 2 * DAY_MS };
  const pending = { ...first, row: "refund_pending" };
  const old = { ...pending, age: 5 * DAY_MS + 1 };
  const gone = { ...old, bundle: "gone" };
  const returned = { ...gone, ledger: "orphaned", refunds: 1, row: "failed" };
  expectBlocked("RefundStep", checkout, { ...pending, age: 0 });
  expectEdge("AdvanceTime", checkout, first);
  expectEdge("RefundStep", first, pending);
  expectBlocked(
    "RefundStep",
    { ...first, provider: "square" },
    { ...pending, provider: "square" },
  );
  expectBlocked("PruneBundle", pending, { ...pending, bundle: "gone" });
  expectEdge("AdvanceTime", pending, old);
  expectEdge("PruneBundle", old, gone);
  const overdue = { ...gone, age: failureCutoff + 1 };
  expectEdge("AdvanceTime", gone, overdue);
  expectBlocked("PruneFailure", overdue, { ...overdue, row: "none" });
  expectEdge("RefundStep", gone, gone);
  expectEdge("RefundStep", gone, returned);
  expectEdge("RefundStep", returned, returned);
  expectBlocked("RefundStep", returned, { ...returned, refunds: 2 });
});

it("removes a failed payment only after its own cutoff", async () => {
  const { expectBlocked, expectEdge } = await orderHistory();
  const cutoff = { ...failed, age: failureCutoff };
  const later = { ...cutoff, age: cutoff.age + 1 };
  expectEdge("AdvanceTime", failed, cutoff);
  expectBlocked("PruneFailure", cutoff, { ...cutoff, row: "none" });
  expectEdge("AdvanceTime", cutoff, later);
  expectEdge("PruneFailure", later, { ...later, row: "none" });
});

it("distinguishes a receipt from a whole order after a refusal expires on the Square clock", async () => {
  const { expectBlocked, expectEdge, start } = await orderHistory();
  const square = { ...checkout, provider: "square" };
  const hold = { ...square, row: "reserved" };
  const refused = { ...square, row: "failed" };
  const old = { ...refused, age: failureCutoff + 1 };
  const open = { ...old, row: "none" };
  const receipt = { ...open, bundle: "receipt" };
  const ticket = { ...sale, age: old.age, provider: "square" };
  expect(start(square)).toBe(true);
  expectEdge("ReserveStep", square, hold);
  expectEdge("SettleFailed", hold, refused);
  expectEdge("AdvanceTime", refused, old);
  expectEdge("PruneFailure", old, open);
  // Only the clock comes from Square. The abstract callback can still book.
  expectEdge("DeliveryStep", open, ticket);
  const kept = { ...old, bundle: "receipt" };
  expectEdge("KeepReceipt", old, kept);
  expectEdge("PruneFailure", kept, receipt);
  expectEdge("DeliveryStep", receipt, receipt);
  expectBlocked("DeliveryStep", receipt, ticket);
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
    const ownStart = { ...checkout, provider };
    expectEdge("AdvanceTime", ownStart, { ...ownStart, age });
    expect(safe({ ...other, age })).toBe(false);
    expectBlocked("AdvanceTime", other, { ...other, age });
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
  const paid = { ...live, paid: 1 };
  const behind = { ...paid, provider: "canceled" };
  const done = { ...behind, recorded: 1, stored: "canceled" };
  expect(start(live)).toBe(true);
  expect(start(paid)).toBe(false);
  expectEdge("ProviderStep", live, paid);
  expectBlocked("ProviderStep", paid, live);
  expectEdge("ProviderStep", live, behind);
  expectEdge("ProviderStep", paid, behind);
  expectBlocked("ProviderStep", behind, paid);
  expectBlocked("ProviderStep", done, { ...done, provider: "active" });
  expectEdge("CommandStep", paid, behind);
  expect(safe({ ...behind, stored: "canceled" })).toBe(false);
  expectBlocked("CommandStep", behind, { ...behind, stored: "canceled" });
  expectEdge("CommandStep", behind, done);
  expectEdge("CommandStep", done, done);
  expectBlocked("CommandStep", done, behind);
});
