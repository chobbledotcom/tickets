// test-groups: run-alone
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { once } from "#fp";
import { requireValue } from "#shared/required-value.ts";
import { SubscriptionStatusSchema } from "#shared/subscriptions/plan.ts";
import { checkoutFacts } from "#test/shared/evidence/fixtures/subscriptions/cancellation-checkout.ts";
import { liveStatus } from "#test/shared/evidence/fixtures/subscriptions/records-facts.ts";

/** Replays share the original database, provider calls and payment rows. */
const clean = once(async () => {
  const checkouts = await checkoutFacts();
  const checkout = (scenario: string, attempt = 1) =>
    requireValue(
      checkouts.find(
        (fact) => fact.scenario === scenario && fact.attempt === attempt,
      ),
      `Missing checkout evidence: ${scenario}/${attempt}`,
    );
  return { checkout, checkouts };
});

const repeat = ["retry", "placeholder", "ledger-interrupted", "anchorless"];
const refusals = ["refused", "missing", "unavailable"];
const protectedCases = ["booked", "orphaned", "foreign", "occupied"];
const recordedMoney = {
  authorityLocal: "recorded",
  authorityReturned: 600,
  authorityRows: 1,
  held: 0,
  paymentLegs: 1,
  refundCash: 600,
  refundLegs: 1,
};
const recordedRefund = (cancels: number, reads: number) => ({
  probe: { cancels, confirmed: true, reads, refunds: 1 },
  result: { refunded: true, threw: false },
  stored: { ...recordedMoney, durableRefunded: true, failureStored: true },
});
const refusedEnd = (reads: number, held = 1) => ({
  probe: {
    cancels: 1,
    confirmed: false,
    heldAtCancel: 1,
    planAtCancel: 1,
    reads,
    refunds: 0,
  },
  result: { refunded: false, threw: true },
  stored: {
    authorityRows: 0,
    durableRefunded: false,
    failureStored: true,
    held,
    paymentLegs: 0,
    refundLegs: 0,
  },
});

type Delivery = Awaited<ReturnType<typeof checkoutFacts>>[number];

const checkRefundOrder = ({ probe, start, result, stored }: Delivery) => {
  if (!liveStatus[start.status])
    expect(probe).toMatchObject({ cancels: 0, reads: 0 });
  if (probe.refunds > 0) {
    expect(probe.confirmed).toBe(true);
    if (liveStatus[start.status]) {
      expect(probe.endOrder).toBeGreaterThan(0);
      expect(probe.endOrder).toBeLessThan(probe.refundOrder);
    }
  }
  if (result.refunded) {
    expect(stored.authorityReturned).toBe(600);
    expect(probe).toMatchObject({ confirmed: true, refunds: 1 });
    expect(result.threw).toBe(false);
  }
};

const checkClaim = ({
  stored,
  scenario,
  probe,
  result,
  rejection,
}: Delivery) => {
  if (stored.durableRefunded || stored.authorityLocal === "recorded")
    expect(stored).toMatchObject(recordedMoney);
  if (stored.authorityReturned === 600 && stored.refundLegs === 0)
    expect(stored).toMatchObject({
      authorityLocal: "due",
      held: scenario === "unreadable" ? 0 : 1,
    });
  if (protectedCases.includes(scenario) || scenario === "unreadable") return;
  if (probe.cancels > 0) expect(probe.planAtCancel).toBe(1);
  if (rejection.refundable && probe.cancels > 0)
    expect(probe.heldAtCancel).toBe(1);
  if (
    scenario !== "anchorless" &&
    result.threw &&
    !probe.confirmed &&
    rejection.refundable
  )
    expect(stored).toMatchObject({ failureStored: true, held: 1 });
};

describe("subscription checkout cancellation", () => {
  it("checks each delivery and keeps the same booking and subscription on retry", async () => {
    const { checkout, checkouts } = await clean();
    const expected = [
      ...repeat,
      "read-ended",
      "already-ended",
      "unreadable",
      "unpaid-charge",
      ...protectedCases,
      ...refusals.map((reason) => `both-${reason}`),
      ...SubscriptionStatusSchema.options.flatMap((status) => [
        `failed-start-${status}`,
        `failed-end-${status}`,
      ]),
    ];
    expect(
      checkouts.map((row) => `${row.scenario}:${row.attempt}`).toSorted(),
    ).toEqual(
      expected
        .flatMap((name) =>
          (repeat.includes(name) ? [1, 2, 3] : [1]).map((n) => `${name}:${n}`),
        )
        .toSorted(),
    );
    for (const scenario of repeat) {
      const first = checkout(scenario);
      for (const attempt of [2, 3]) {
        const next = checkout(scenario, attempt);
        expect(next.stored.plans).toEqual(first.stored.plans);
        expect(next.start.id).toBe(first.start.id);
      }
    }
  });

  it("ends the subscription before the refund and targets the original charge", async () => {
    const { checkouts } = await clean();
    for (const delivery of checkouts) {
      const { probe, rejection, start, stored, invoiceReads } = delivery;
      checkRefundOrder(delivery);
      expect(invoiceReads).toBe(0);
      expect(start).toMatchObject({
        amount: 600,
        id: "sub_failed",
        interval: "month",
        listingId: 1,
      });
      expect(rejection.sessionId).toBe("cs_failed");
      expect(rejection.paymentReference).toBe(
        rejection.refundable ? "pi_failed" : "",
      );
      expect(probe).toMatchObject({
        confirmed: !liveStatus[start.status] || !liveStatus[probe.observed],
        refundBeforeEnd: 0,
        refundReference: probe.refunds ? rejection.paymentReference : "",
      });
      expect(probe.refunds).toBeLessThanOrEqual(1);
      expect(stored.refundLegs).toBeLessThanOrEqual(1);
    }
  });

  it("retains the plan and the refund claim until the money is recorded", async () => {
    const { checkouts } = await clean();
    for (const delivery of checkouts) {
      const { scenario, start, stored } = delivery;
      checkClaim(delivery);
      const { plans } = stored;
      const plan = plans[0];
      if (plan) {
        expect(plan).toMatchObject({
          recurringInterval: start.interval,
          recurringPrice: start.amount,
          recurringTax: 0,
          subscriptionId: start.id,
        });
      }
      if (protectedCases.includes(scenario) || scenario === "unreadable")
        continue;
      expect(plans).toHaveLength(1);
      const retained = requireValue(plan, "Missing retained plan");
      expect(retained).toMatchObject({
        listingId: 1,
        quantity: 0,
        subscriptionStatus: start.status,
      });
      expect(retained.id).toBeGreaterThan(0);
      expect(retained.attendeeId).toBeGreaterThan(0);
    }
  });

  it("resumes a refused cancellation and replays one recorded refund", async () => {
    const { checkout } = await clean();
    for (const scenario of ["retry", "placeholder"]) {
      expect(checkout(scenario)).toMatchObject({
        ...refusedEnd(1),
        entrypoint: "rejected",
        start: { status: "trialing" },
      });
      for (const attempt of [2, 3]) {
        expect(checkout(scenario, attempt)).toMatchObject({
          ...recordedRefund(2, 1),
          entrypoint:
            scenario === "placeholder" && attempt === 2
              ? "placeholder"
              : "rejected",
          start: { status: "trialing" },
        });
      }
    }
  });

  it("records a returned refund on retry without a second payment or refund", async () => {
    const { checkout } = await clean();
    expect(checkout("ledger-interrupted")).toMatchObject({
      probe: { cancels: 1, confirmed: true, reads: 0, refunds: 1 },
      result: { refunded: false, threw: true },
      stored: {
        authorityLocal: "due",
        authorityReturned: 600,
        authorityRows: 1,
        durableRefunded: false,
        failureStored: true,
        held: 1,
        paymentLegs: 0,
        refundLegs: 0,
      },
    });
    for (const attempt of [2, 3]) {
      expect(checkout("ledger-interrupted", attempt)).toMatchObject(
        recordedRefund(2, 0),
      );
    }
  });

  it("protects durable booked and orphaned dispositions without HTTP history", async () => {
    const { checkout } = await clean();
    for (const scenario of protectedCases) {
      expect(checkout(scenario)).toMatchObject({
        probe: { cancels: 0, reads: 0, refunds: 0 },
        result: { refunded: false, threw: false },
        stored: {
          authorityRows: 0,
          durableRefunded: false,
          failureStored: false,
          held: 0,
          paymentLegs: Number(scenario === "booked" || scenario === "orphaned"),
          refundCash: 0,
          refundLegs: 0,
        },
      });
      if (scenario !== "booked")
        expect(checkout(scenario).stored.plans).toEqual([]);
    }
    expect(checkout("booked").stored.plans).toEqual([
      expect.objectContaining({ quantity: 1 }),
    ]);
  });

  it("leaves the refund due in Money when the order cannot name a booking", async () => {
    const { checkout } = await clean();
    expect(checkout("unreadable")).toMatchObject({
      probe: {
        cancels: 1,
        confirmed: true,
        heldAtCancel: 0,
        planAtCancel: 0,
        reads: 0,
        refunds: 1,
      },
      result: { refunded: true, threw: false },
      stored: {
        authorityLocal: "due",
        authorityReturned: 600,
        authorityRows: 1,
        durableRefunded: false,
        failureStored: false,
        held: 0,
        paymentLegs: 0,
        plans: [],
        refundCash: 0,
        refundLegs: 0,
      },
    });
  });

  it("retains the valid quantity-zero plan on every anchorless delivery", async () => {
    const { checkout } = await clean();
    for (const attempt of [1, 2, 3]) {
      expect(checkout("anchorless", attempt)).toMatchObject({
        ...refusedEnd(1, attempt === 1 ? 1 : 0),
        start: { id: "sub_failed", status: "trialing" },
      });
    }
  });

  it("cancels every live start and refunds every confirmed end", async () => {
    const { checkout } = await clean();
    for (const status of SubscriptionStatusSchema.options) {
      const live = liveStatus[status];
      const initial = checkout(`failed-start-${status}`);
      expect(initial).toMatchObject(recordedRefund(live ? 1 : 0, 0));
      expect(initial.start.status).toBe(status);
      expect(initial.probe.observed).toBe(live ? "canceled" : status);
      const end = checkout(`failed-end-${status}`);
      expect(end).toMatchObject(live ? refusedEnd(0) : recordedRefund(1, 0));
      expect(end.probe.observed).toBe(status);
    }
    expect(checkout("already-ended")).toMatchObject({
      ...recordedRefund(0, 0),
      start: { status: "canceled" },
    });
    expect(checkout("read-ended")).toMatchObject(recordedRefund(1, 1));
    for (const reason of refusals) {
      expect(checkout(`both-${reason}`)).toMatchObject({
        ...refusedEnd(1),
        start: { status: "trialing" },
      });
    }
    expect(checkout("unpaid-charge")).toMatchObject({
      probe: { cancels: 1, confirmed: true, reads: 0, refunds: 0 },
      rejection: { paymentReference: "", refundable: false },
      result: { refunded: false, threw: false },
      stored: {
        authorityRows: 0,
        durableRefunded: false,
        failureStored: true,
        held: 0,
        paymentLegs: 0,
        refundLegs: 0,
      },
    });
  });
});
