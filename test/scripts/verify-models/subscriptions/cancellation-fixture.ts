import { expect } from "@std/expect";
import type { CancellationFacts } from "#scripts/verify-models/subscriptions/cancellation-facts.ts";
import { liveStatus } from "#scripts/verify-models/subscriptions/records-facts.ts";

const ended = (status: string) =>
  status === "canceled" || status === "incomplete_expired";

/** The provider can refuse a cancel because the subscription already ended. */
const expectedAnswer = (owner: CancellationFacts["owners"][number]) => {
  if (owner.threw) return "threw";
  if (!ended(owner.observed)) return "not_cancelled";
  return owner.invoicesRead ? "cancelled" : "behind";
};

const assertOwner = (owner: CancellationFacts["owners"][number]) => {
  const committed = owner.invoicesRead && owner.identityCurrent && !owner.threw;
  const posts = committed && owner.finalInvoices === 2;
  const answer = expectedAnswer(owner);
  const cash = posts ? 600 : 0;
  const legs = posts ? 2 : 0;
  expect(owner).toMatchObject({
    after: committed && !ended(owner.before) ? owner.observed : owner.before,
    answer,
    cancels: 1,
    cash: 2 * cash,
    firstCash: cash,
    firstInvoice: "in_final_a",
    firstLegs: legs,
    legs: 2 * legs,
    planKept: true,
    quantity: 1,
    secondCash: cash,
    secondInvoice: "in_final_b",
    secondLegs: legs,
  });
  expect([0, 2]).toContain(owner.finalInvoices);
  expect(owner.firstGroup).not.toBe(owner.secondGroup);
  if (answer === "cancelled") expect(ended(owner.after)).toBe(true);
  if (!owner.identityCurrent) expect(owner.threw).toBe(true);
};

const assertRefund = (row: CancellationFacts["checkouts"][number]) => {
  expect(row).toMatchObject({
    confirmed: ended(row.start) || ended(row.observed),
    refundBeforeEnd: 0,
    refundReference: row.refunds ? row.paymentReference : "",
  });
  expect(row.refunds).toBeLessThanOrEqual(1);
  expect(row.refundLegs).toBeLessThanOrEqual(1);
  if (row.planRows > 0) expect(row.planKept).toBe(true);
  if (ended(row.start)) expect(row).toMatchObject({ cancels: 0, reads: 0 });
  if (row.refunds > 0) {
    expect(row.confirmed).toBe(true);
    if (!ended(row.start)) {
      expect(row.endOrder).toBeGreaterThan(0);
      expect(row.endOrder).toBeLessThan(row.refundOrder);
    }
  }
  if (row.refunded)
    expect(row).toMatchObject({
      authorityReturned: 600,
      confirmed: true,
      refunds: 1,
      threw: false,
    });
  if (["booked", "orphaned", "occupied", "foreign"].includes(row.disposition))
    expect(row).toMatchObject({ cancels: 0, reads: 0, refunds: 0 });
};

const assertRetainedPlan = (row: CancellationFacts["checkouts"][number]) => {
  if (!["failed", "anchorless"].includes(row.disposition)) return;
  expect(row).toMatchObject({
    after: row.start,
    listingId: 1,
    owned: true,
    planKept: true,
    planRows: 1,
    quantity: 0,
    signedOrder: true,
  });
  expect(row.bookingId).toBeGreaterThan(0);
  expect(row.attendeeId).toBeGreaterThan(0);
  if (row.cancels > 0) expect(row.planAtCancel).toBe(1);
  if (row.disposition === "anchorless") {
    expect(row).toMatchObject({ refunds: 0, threw: true });
    return;
  }
  assertRefundAuthority(row);
};

const assertRefundAuthority = (row: CancellationFacts["checkouts"][number]) => {
  if (row.chargeNamed && row.cancels > 0) expect(row.heldAtCancel).toBe(1);
  if (row.threw && !row.confirmed && row.chargeNamed)
    expect(row).toMatchObject({ failureStored: true, held: 1 });
  if (row.durableRefunded || row.authorityLocal === "recorded")
    expect(row).toMatchObject({
      authorityLocal: "recorded",
      authorityReturned: 600,
      authorityRows: 1,
      held: 0,
      paymentLegs: 1,
      refundCash: 600,
      refundLegs: 1,
    });
  if (row.authorityReturned === 600 && row.refundLegs === 0)
    expect(row).toMatchObject({ authorityLocal: "due", held: 1 });
};

const assertTargets = (
  row: CancellationFacts["owners" | "checkouts"][number],
) => {
  expect(row).toMatchObject({
    invoiceIdentityKept: true,
    invoiceRequestId: row.invoiceReads > 0 ? row.subscriptionId : "",
    readIdentityKept: true,
    readRequestId: row.reads > 0 ? row.subscriptionId : "",
    requestId: row.cancels > 0 ? row.subscriptionId : "",
  });
};

export const assertCancellation = ({
  owners,
  checkouts,
  writes,
}: CancellationFacts) => {
  for (const owner of owners) {
    assertTargets(owner);
    assertOwner(owner);
  }
  for (const checkout of checkouts) {
    assertTargets(checkout);
    assertRefund(checkout);
    assertRetainedPlan(checkout);
  }
  for (const write of writes) {
    const allowed = ended(write.target)
      ? liveStatus[write.before]
      : write.before === write.snapshot;
    expect(write).toMatchObject({
      affected: Number(allowed),
      after: allowed ? write.target : write.before,
    });
  }
};
