import { expect } from "@std/expect";
import { eventGroup } from "#accounting/refs.ts";
import { withSubscriptionDb } from "#scripts/verify-models/subscriptions/environment.ts";
import type {
  CancellationFacts,
  CancellationTransfer,
} from "#test/shared/evidence/fixtures/subscriptions/cancellation-facts.ts";
import { liveStatus } from "#test/shared/evidence/fixtures/subscriptions/records-facts.ts";

/** The ledger stores only the keyed group, not the provider invoice id. */
const finalTransfers = () =>
  withSubscriptionDb(async () => {
    const groups = await Promise.all([
      eventGroup(["renewal", "in_final_a"]),
      eventGroup(["renewal", "in_final_b"]),
    ]);
    return groups.toSorted().flatMap((group) => [
      { amount: 600, eventGroup: group, kind: "payment" },
      { amount: 600, eventGroup: group, kind: "sale" },
    ]);
  });

/** The provider can refuse a cancel because the subscription already ended. */
const expectedAnswer = (owner: CancellationFacts["owners"][number]) => {
  if (owner.threw) return "threw";
  if (owner.observed === "unread" || liveStatus[owner.observed])
    return "not_cancelled";
  return owner.invoicesRead ? "cancelled" : "behind";
};

const assertOwner = (
  owner: CancellationFacts["owners"][number],
  paid: readonly CancellationTransfer[],
) => {
  const committed = owner.invoicesRead && owner.identityCurrent && !owner.threw;
  const answer = expectedAnswer(owner);
  expect(owner).toMatchObject({
    after:
      committed && liveStatus[owner.before] ? owner.observed : owner.before,
    answer,
    cancels: 1,
    invoiceIdentityKept: true,
    invoiceRequestId: owner.invoiceReads > 0 ? owner.subscriptionId : "",
    planKept: true,
    quantity: 1,
    subscriptionId: "sub_owner",
  });
  expect([0, 2]).toContain(owner.finalInvoices);
  const posted = committed && owner.finalInvoices === 2;
  expect(owner.transfers).toEqual(posted ? paid : []);
  if (posted)
    expect(new Set(owner.transfers.map((leg) => leg.eventGroup)).size).toBe(2);
  if (answer === "cancelled") expect(liveStatus[owner.after]).toBe(false);
  if (!owner.identityCurrent) expect(owner.threw).toBe(true);
};

const assertRefund = (row: CancellationFacts["checkouts"][number]) => {
  expect(row).toMatchObject({
    confirmed: !liveStatus[row.start] || !liveStatus[row.observed],
    invoiceReads: 0,
    paymentReference: row.chargeNamed ? "pi_failed" : "",
    refundBeforeEnd: 0,
    refundReference: row.refunds ? row.paymentReference : "",
    sessionId: "cs_failed",
    subscriptionId: "sub_failed",
  });
  expect(row.refunds).toBeLessThanOrEqual(1);
  expect(row.refundLegs).toBeLessThanOrEqual(1);
  if (row.planRows > 0) expect(row.planKept).toBe(true);
  if (!liveStatus[row.start])
    expect(row).toMatchObject({ cancels: 0, reads: 0 });
  if (row.refunds > 0) {
    expect(row.confirmed).toBe(true);
    if (liveStatus[row.start]) {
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
};

const assertRetainedPlan = (row: CancellationFacts["checkouts"][number]) => {
  if (
    ["booked", "orphaned", "occupied", "foreign", "unreadable"].includes(
      row.scenario,
    )
  )
    return;
  expect(row).toMatchObject({
    after: row.start,
    listingId: 1,
    planKept: true,
    planRows: 1,
    quantity: 0,
  });
  expect(row.bookingId).toBeGreaterThan(0);
  expect(row.attendeeId).toBeGreaterThan(0);
  if (row.cancels > 0) expect(row.planAtCancel).toBe(1);
  if (row.scenario === "anchorless") {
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
    cancelIdentityKept: true,
    readIdentityKept: true,
    readRequestId: row.reads > 0 ? row.subscriptionId : "",
    requestId: row.cancels > 0 ? row.subscriptionId : "",
  });
};

export const assertCancellation = async ({
  owners,
  checkouts,
  writes,
}: CancellationFacts) => {
  const paid = await finalTransfers();
  for (const owner of owners) {
    assertTargets(owner);
    assertOwner(owner, paid);
  }
  for (const checkout of checkouts) {
    assertTargets(checkout);
    assertRefund(checkout);
    assertRetainedPlan(checkout);
  }
  for (const write of writes) {
    const allowed = liveStatus[write.target]
      ? write.before === write.snapshot
      : liveStatus[write.before];
    expect(write).toMatchObject({
      affected: Number(allowed),
      after: allowed ? write.target : write.before,
    });
  }
};
