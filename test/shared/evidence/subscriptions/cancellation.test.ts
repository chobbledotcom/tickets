// test-groups: run-alone
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { requireValue } from "#shared/required-value.ts";
import { SubscriptionStatusSchema } from "#shared/subscriptions/plan.ts";
import { cleanFacts } from "#test/scripts/verify-models/registered-model.ts";
import { cancellationFacts } from "#test/shared/evidence/fixtures/subscriptions/cancellation.ts";
import type { CancellationFacts } from "#test/shared/evidence/fixtures/subscriptions/cancellation-facts.ts";
import { liveStatus } from "#test/shared/evidence/fixtures/subscriptions/records-facts.ts";
import { assertCancellation } from "./cancellation-fixture.ts";

/** Replays share the original database, provider calls and payment rows. */
const [clean, setClean] = cleanFacts<CancellationFacts>("cancellation");
const owner = (scenario: string) =>
  requireValue(
    clean().owners.find((fact) => fact.scenario === scenario),
    `Missing owner evidence: ${scenario}`,
  );
const checkout = (scenario: string, attempt = 1) =>
  requireValue(
    clean().checkouts.find(
      (fact) => fact.scenario === scenario && fact.attempt === attempt,
    ),
    `Missing checkout evidence: ${scenario}/${attempt}`,
  );

const repeat = ["retry", "placeholder", "ledger-interrupted", "anchorless"];
const fields = ["attendee", "listing", "subscription", "id"];
const refusals = ["refused", "missing", "unavailable"];

const recordedRefund = {
  authorityLocal: "recorded",
  authorityReturned: 600,
  authorityRows: 1,
  confirmed: true,
  durableRefunded: true,
  failureStored: true,
  held: 0,
  paymentLegs: 1,
  refundCash: 600,
  refunded: true,
  refundLegs: 1,
  refunds: 1,
  threw: false,
};

const refusedEnd = {
  authorityRows: 0,
  cancels: 1,
  confirmed: false,
  durableRefunded: false,
  failureStored: true,
  held: 1,
  heldAtCancel: 1,
  paymentLegs: 0,
  planAtCancel: 1,
  reads: 1,
  refunded: false,
  refundLegs: 0,
  refunds: 0,
  threw: true,
};

describe("subscription cancellation", () => {
  beforeAll(async () => {
    setClean(await cancellationFacts());
  });

  it("checks each owner result, retained plan and refund at every delivery", async () => {
    const { owners, checkouts } = clean();
    const statuses = SubscriptionStatusSchema.options;
    const expectedOwners = [
      "owner-final",
      "owner-no-renewals",
      "owner-read-ended",
      "owner-read-live",
      "owner-ledger-fault",
      "owner-stale-status",
      ...fields.flatMap((field) => [
        `owner-replaced-${field}`,
        `owner-no-renewals-replaced-${field}`,
      ]),
      ...refusals.flatMap((reason) => [
        `owner-both-${reason}`,
        `owner-invoice-${reason}`,
      ]),
      ...statuses.map((status) => `owner-observed-${status}`),
    ];
    const expectedCheckouts = [
      ...repeat,
      "read-ended",
      "already-ended",
      "unreadable",
      "foreign",
      "unpaid-charge",
      "booked",
      "orphaned",
      "occupied",
      ...refusals.map((reason) => `both-${reason}`),
      ...statuses.flatMap((status) => [
        `failed-start-${status}`,
        `failed-end-${status}`,
      ]),
    ];
    expect(owners.map((row) => row.scenario).toSorted()).toEqual(
      expectedOwners.toSorted(),
    );
    expect(
      checkouts.map((row) => `${row.scenario}:${row.attempt}`).toSorted(),
    ).toEqual(
      expectedCheckouts
        .flatMap((name) =>
          (repeat.includes(name) ? [1, 2, 3] : [1]).map((n) => `${name}:${n}`),
        )
        .toSorted(),
    );
    for (const scenario of repeat) {
      const { attendeeId, bookingId, subscriptionId } = checkout(scenario);
      for (const attempt of [2, 3])
        expect(checkout(scenario, attempt)).toMatchObject({
          attendeeId,
          bookingId,
          subscriptionId,
        });
    }
    await assertCancellation(clean());
  });

  it("runs the complete guarded status domain and preserves an ended row", () => {
    const statuses = SubscriptionStatusSchema.options;
    const lives = statuses.filter((status) => liveStatus[status]);
    const expected = lives.flatMap((snapshot) =>
      statuses.flatMap((before) =>
        statuses.map((target) => `${snapshot}/${before}/${target}`),
      ),
    );
    expect(
      clean()
        .writes.map((fact) => `${fact.snapshot}/${fact.before}/${fact.target}`)
        .toSorted(),
    ).toEqual(expected.toSorted());
  });

  it("records every observed status after the final invoice read", () => {
    for (const status of SubscriptionStatusSchema.options) {
      expect(owner(`owner-observed-${status}`)).toMatchObject({
        after: status,
        answer: liveStatus[status] ? "not_cancelled" : "cancelled",
        finalInvoices: 2,
        observed: status,
        threw: false,
      });
    }
    expect(owner("owner-final")).toMatchObject({
      after: "canceled",
      answer: "cancelled",
      finalInvoices: 2,
      invoiceReads: 1,
      reads: 0,
    });
    expect(owner("owner-read-ended")).toMatchObject({
      after: "canceled",
      answer: "cancelled",
      cancels: 1,
      finalInvoices: 2,
      invoiceReads: 1,
      reads: 1,
    });
    expect(owner("owner-read-live")).toMatchObject({
      after: "past_due",
      answer: "not_cancelled",
      finalInvoices: 2,
      invoiceReads: 1,
      observed: "past_due",
      reads: 1,
      threw: false,
    });
  });

  it("separates external end confirmation from refused local invoice work", () => {
    for (const reason of refusals) {
      expect(owner(`owner-invoice-${reason}`)).toMatchObject({
        after: "active",
        answer: "behind",
        invoiceReads: 1,
        invoiceRequestId: "sub_owner",
        invoicesRead: false,
        observed: "canceled",
        transfers: [],
      });
      expect(owner(`owner-both-${reason}`)).toMatchObject({
        after: "active",
        answer: "not_cancelled",
        cancels: 1,
        invoiceReads: 0,
        invoicesRead: false,
        observed: "unread",
        reads: 1,
        transfers: [],
      });
    }
    expect(owner("owner-ledger-fault")).toMatchObject({
      after: "active",
      answer: "threw",
      finalInvoices: 2,
      threw: true,
      transfers: [],
    });
  });

  it("allows stale status money but refuses every replaced booking identity", () => {
    expect(owner("owner-stale-status")).toMatchObject({
      after: "canceled",
      answer: "not_cancelled",
      before: "canceled",
      finalInvoices: 2,
      identityCurrent: true,
      observed: "trialing",
      threw: false,
    });
    for (const field of fields) {
      expect(owner(`owner-replaced-${field}`)).toMatchObject({
        after: "active",
        answer: "threw",
        finalInvoices: 2,
        identityCurrent: false,
        threw: true,
        transfers: [],
      });
    }
  });

  it("records an empty invoice list and refuses replaced identities without money", () => {
    expect(owner("owner-no-renewals")).toMatchObject({
      after: "canceled",
      answer: "cancelled",
      finalInvoices: 0,
      invoicesRead: true,
      threw: false,
      transfers: [],
    });
    for (const field of fields) {
      expect(owner(`owner-no-renewals-replaced-${field}`)).toMatchObject({
        after: "active",
        answer: "threw",
        finalInvoices: 0,
        identityCurrent: false,
        invoicesRead: true,
        threw: true,
        transfers: [],
      });
    }
  });

  it("resumes a refused cancellation and replays one recorded refund", () => {
    for (const scenario of ["retry", "placeholder"]) {
      expect(checkout(scenario)).toMatchObject({
        ...refusedEnd,
        after: "trialing",
        entrypoint: "rejected",
        quantity: 0,
      });
      for (const attempt of [2, 3]) {
        expect(checkout(scenario, attempt)).toMatchObject({
          ...recordedRefund,
          after: "trialing",
          cancels: 2,
          entrypoint:
            scenario === "placeholder" && attempt === 2
              ? "placeholder"
              : "rejected",
          quantity: 0,
          reads: 1,
        });
      }
    }
  });

  it("records a returned refund on retry without a second payment or refund", () => {
    expect(checkout("ledger-interrupted")).toMatchObject({
      authorityLocal: "due",
      authorityReturned: 600,
      authorityRows: 1,
      cancels: 1,
      confirmed: true,
      durableRefunded: false,
      failureStored: true,
      held: 1,
      paymentLegs: 0,
      reads: 0,
      refunded: false,
      refundLegs: 0,
      refunds: 1,
      threw: true,
    });
    for (const attempt of [2, 3]) {
      expect(checkout("ledger-interrupted", attempt)).toMatchObject({
        ...recordedRefund,
        cancels: 2,
        reads: 0,
      });
    }
  });

  it("protects durable booked and orphaned dispositions without HTTP history", () => {
    for (const scenario of ["booked", "orphaned", "foreign", "occupied"]) {
      expect(checkout(scenario)).toMatchObject({
        authorityRows: 0,
        cancels: 0,
        reads: 0,
        refunded: false,
        refundLegs: 0,
        refunds: 0,
        threw: false,
      });
    }
    expect(checkout("booked")).toMatchObject({ planRows: 1, quantity: 1 });
    expect(checkout("orphaned")).toMatchObject({
      paymentLegs: 1,
      planRows: 0,
      quantity: -1,
    });
    expect(checkout("unreadable")).toMatchObject({
      authorityReturned: 600,
      cancels: 1,
      confirmed: true,
      planKept: false,
      planRows: 0,
      quantity: -1,
      refunded: true,
      refunds: 1,
      threw: false,
    });
  });

  it("retains the valid quantity-zero plan on every anchorless delivery", () => {
    for (const attempt of [1, 2, 3]) {
      expect(checkout("anchorless", attempt)).toMatchObject({
        ...refusedEnd,
        after: "trialing",
        held: attempt === 1 ? 1 : 0,
        subscriptionId: "sub_failed",
      });
    }
    for (const scenario of ["unreadable", "foreign", "orphaned", "occupied"])
      expect(checkout(scenario)).toMatchObject({
        planKept: false,
        planRows: 0,
      });
  });

  it("cancels every live start and refunds every confirmed end", () => {
    for (const status of SubscriptionStatusSchema.options) {
      const live = liveStatus[status];
      expect(checkout(`failed-start-${status}`)).toMatchObject({
        ...recordedRefund,
        cancels: live ? 1 : 0,
        observed: live ? "canceled" : status,
        reads: 0,
        start: status,
      });
      expect(checkout(`failed-end-${status}`)).toMatchObject({
        ...(live ? refusedEnd : recordedRefund),
        cancels: 1,
        observed: status,
        reads: 0,
      });
    }
    expect(checkout("already-ended")).toMatchObject({
      ...recordedRefund,
      cancels: 0,
      reads: 0,
      start: "canceled",
    });
    expect(checkout("read-ended")).toMatchObject({
      ...recordedRefund,
      cancels: 1,
      reads: 1,
    });
    for (const reason of refusals) {
      expect(checkout(`both-${reason}`)).toMatchObject({
        ...refusedEnd,
        after: "trialing",
      });
    }
    expect(checkout("unpaid-charge")).toMatchObject({
      authorityRows: 0,
      cancels: 1,
      chargeNamed: false,
      confirmed: true,
      durableRefunded: false,
      failureStored: true,
      held: 0,
      paymentLegs: 0,
      paymentReference: "",
      planRows: 1,
      quantity: 0,
      reads: 0,
      refunded: false,
      refundLegs: 0,
      refunds: 0,
      threw: false,
    });
  });
});
