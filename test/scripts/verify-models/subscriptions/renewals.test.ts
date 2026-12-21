// test-groups: run-alone
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { once } from "#fp";
import { MODEL_TIME } from "#scripts/verify-models/subscriptions/environment.ts";
import { failedJourneyFacts } from "#scripts/verify-models/subscriptions/journey.ts";
import {
  arithmeticFacts,
  RENEWAL_CASES,
} from "#scripts/verify-models/subscriptions/renewal-cases.ts";
import type { PassFacts } from "#scripts/verify-models/subscriptions/renewal-facts.ts";
import { captureRead } from "#scripts/verify-models/subscriptions/renewal-observations.ts";
import {
  corruptRenewal,
  renewalFacts,
} from "#scripts/verify-models/subscriptions/renewals.ts";
import { requireValue } from "#shared/required-value.ts";
import { assertRenewals, taxShare } from "./renewal-laws.ts";

const clean = once(renewalFacts);

/** These two invoices come from one actual checkout and owner cancellation. */
const joined = [
  {
    amount: 1202,
    expectedAt: Date.parse("2024-02-29T10:15:00Z") / 1000,
    invoice: "in_joined_a",
  },
  {
    amount: 303,
    expectedAt: Date.parse("2024-03-29T10:15:00Z") / 1000,
    invoice: "in_joined_last",
  },
];

it("records one result and one provider read per attempt, including refusals", async () => {
  const { operations, invoices, reads } = await clean();
  const expected = RENEWAL_CASES.flatMap(({ name, passes }) =>
    passes.map((pass, index) => ({
      attempt: `${name}:${index}`,
      invoices: pass.invoices.map((input) => ({
        amount: input.amount,
        expectedAt: input.paidAt ?? Date.parse(MODEL_TIME) / 1000,
        foreign: input.foreign ?? false,
        invoice: `in_${name}_${input.id}`,
        reason: input.reason,
      })),
      observed: pass.observed,
      readStatus: pass.read,
    })),
  );
  const attempts = [
    ...expected,
    {
      attempt: "joined:0",
      invoices: joined.slice(0, 1),
      observed: "active",
      readStatus: "found",
    },
    {
      attempt: "joined:1",
      invoices: joined,
      observed: "canceled",
      readStatus: "found",
    },
  ];
  expect(
    operations.map(({ attempt, observed, readStatus }) => ({
      attempt,
      observed,
      readStatus,
    })),
  ).toEqual(
    attempts.map(({ attempt, observed, readStatus }) => ({
      attempt,
      observed,
      readStatus,
    })),
  );
  expect(invoices).toEqual(
    attempts.flatMap(({ attempt, invoices }) =>
      invoices.map((invoice) =>
        expect.objectContaining({ ...invoice, attempt }),
      ),
    ),
  );
  expect(reads).toEqual(
    operations.map(({ attempt, snapshot }) => ({
      ordinal: 0,
      owner: attempt,
      target: snapshot.subscriptionId,
    })),
  );
});

it("keeps the exact split and excludes the first, empty and foreign charges", async () => {
  const { invoices } = await clean();
  const kinds = ["payment", "sale", "vat"];
  /* jscpd:ignore-start -- static data, not code */
  const expected = [
    ["in_normal_a", "subscription_cycle", false, [600], [500], [100]],
    ["in_partial_a", "subscription_cycle", false, [303], [252], [51]],
    ["in_tax_only_a", "subscription_cycle", false, [1], [], [1]],
    ["in_no_tax_a", "subscription_cycle", false, [600], [600], []],
    ["in_excess_a", "subscription_cycle", false, [900], [750], [150]],
    ["in_non_renewals_zero", "subscription_cycle", false, [], [], []],
    ["in_non_renewals_first", "subscription_create", false, [], [], []],
    [
      "in_other_reasons_changed",
      "subscription_update",
      false,
      [600],
      [500],
      [100],
    ],
    ["in_other_reasons_manual", "manual", false, [600], [500], [100]],
    [
      "in_other_reasons_threshold",
      "subscription_threshold",
      false,
      [600],
      [500],
      [100],
    ],
    ["in_other_reasons_unknown", null, false, [600], [500], [100]],
    ["in_currencies_home", "subscription_cycle", false, [600], [500], [100]],
    ["in_currencies_away", "subscription_cycle", true, [], [], []],
    ["in_stale_status_a", "subscription_cycle", false, [600], [500], [100]],
  ] as const;
  /* jscpd:ignore-end */
  const ids = new Set<string>(expected.map(([id]) => id));
  const selected = invoices.filter(
    (row) => row.attempt.endsWith(":0") && ids.has(row.invoice),
  );
  expect(
    selected.map(({ invoice, reason, foreign, after }) => [
      invoice,
      reason,
      foreign,
      ...kinds.map((kind) =>
        after.filter((leg) => leg.kind === kind).map((leg) => leg.amount),
      ),
    ]),
  ).toEqual(expected);
});

it("keeps a refused or failed pass distinct from an empty invoice list", async () => {
  const { operations } = await clean();
  const results = operations.filter(({ attempt }) =>
    /^(empty|conflict|rollback|read_)/.test(attempt),
  );
  expect(
    results.map(({ attempt, outcome, report, after }) => [
      attempt,
      outcome,
      report,
      after.subscriptionStatus,
    ]),
  ).toEqual([
    ["empty:0", "returned", "recorded", "canceled"],
    ["conflict:0", "returned", "recorded", "active"],
    ["conflict:1", "ledger_conflict", undefined, "active"],
    ["rollback:0", "write_fault", undefined, "trialing"],
    ["rollback:1", "returned", "recorded", "canceled"],
    ["read_missing:0", "returned", "refused", "trialing"],
    ["read_invalid:0", "returned", "refused", "trialing"],
    ["read_unavailable:0", "returned", "unavailable", "trialing"],
  ]);
});

it("passes the original booking and frozen plan to each writer", async () => {
  const { operations, invoices } = await clean();
  const byAttempt = new Map(operations.map((op) => [op.attempt, op]));
  for (const [index, sample] of RENEWAL_CASES.entries()) {
    const id = index * 2 + 1;
    const start = requireValue(
      byAttempt.get(`${sample.name}:0`),
      `Missing initial attempt for ${sample.name}`,
    );
    expect(start.snapshot).toMatchObject({
      attendeeId: id,
      id,
      listingId: id,
      quantity: 1,
      recurringInterval: "month",
      recurringPrice: sample.price,
      recurringTax: sample.tax,
      subscriptionId: `sub_${sample.name}`,
      subscriptionStatus: "trialing",
    });
  }
  for (const invoice of invoices)
    if (invoice.attempt.endsWith(":0")) expect(invoice.before).toEqual([]);
});

it("rounds the original VAT share exactly at and around half units and the integer limit", () => {
  const rows = arithmeticFacts();
  expect(rows.map((row) => row.caseId).toSorted()).toEqual([
    "above_plan",
    "below_half",
    "below_one",
    "below_plan",
    "excess",
    "half_up",
    "large",
    "no_tax",
    "planned",
    "tax_only",
    "zero",
  ]);
  for (const { amount, price, tax, observedTax } of rows) {
    expect(price).toBeGreaterThan(0);
    expect(amount).toBeGreaterThanOrEqual(0);
    expect(tax).toBeGreaterThanOrEqual(0);
    expect(tax).toBeLessThanOrEqual(price);
    expect(observedTax).toBe(taxShare(amount, tax, price));
  }
  expect(rows).toContainEqual({
    amount: 200_000_004,
    caseId: "below_half",
    observedTax: 100_000_001,
    price: 200_000_003,
    tax: 100_000_001,
  });
});

it("posts exact legs once, or keeps both the stored plan and the ledger on refusal", async () => {
  assertRenewals(await clean());
});

it("each replay sees the previous commit, even after rollback or a conflicting payment", async () => {
  const { operations, invoices } = await clean();
  for (const name of ["normal", "rollback", "conflict", "joined"]) {
    const [first, replay] = operations.filter((op) =>
      op.attempt.startsWith(`${name}:`),
    );
    const start = requireValue(first, `Missing ${name} attempt`);
    const next = requireValue(replay, `Missing ${name} replay`);
    expect(next.before).toEqual(start.after);
    expect(next.snapshot).toEqual(start.after);
    for (const original of invoices.filter(
      (item) => item.attempt === start.attempt,
    )) {
      const repeated = invoices.filter(
        (item) =>
          item.attempt === next.attempt && item.invoice === original.invoice,
      );
      expect(repeated).toEqual([
        expect.objectContaining({ before: original.after }),
      ]);
    }
  }
  expect(
    operations
      .filter((op) => op.outcome === "booking_fence")
      .map((op) => op.attempt),
  ).toEqual([
    "identity_id:0",
    "identity_attendee:0",
    "identity_listing:0",
    "identity_subscription:0",
  ]);
  expect(
    operations.find((op) => op.attempt === "stale_status:0"),
  ).toMatchObject({
    after: { subscriptionStatus: "canceled" },
    before: { subscriptionStatus: "canceled" },
    outcome: "returned",
  });
});

it("keeps equal payments distinct at the 100 invoice limit", async () => {
  const { invoices } = await clean();
  const hundred = invoices.filter((row) => row.attempt === "hundred:0");
  expect(hundred.map((row) => row.invoice)).toEqual(
    Array.from({ length: 100 }, (_, index) => `in_hundred_paid_${index}`),
  );
  const posted = hundred.flatMap((row) => row.after);
  expect(new Set(posted.map((leg) => leg.reference)).size).toBe(300);
  expect(new Set(posted.map((leg) => leg.eventGroup)).size).toBe(100);
});

it("detects a stored VAT defect through the real database boundary", async () => {
  const corrupted = await corruptRenewal();
  const invoice = requireValue(
    corrupted.invoices[0],
    "Missing corrupted invoice",
  );
  expect(invoice.after.find((leg) => leg.kind === "vat")?.amount).toBe(101);
  expect(() => assertRenewals(corrupted)).toThrow();
});

it("one plan survives listing edits, renewal, and owner cancellation", async () => {
  const { journeys, operations } = await clean();
  const first = requireValue(journeys[0], "Missing joined plan");
  expect(first.booking).toBeGreaterThan(0);
  const plan = {
    attendee: 50000,
    attendeeAccount: "attendee:50000",
    booking: first.booking,
    checkoutAt: Date.parse("2024-01-31T10:15:00Z") / 1000,
    expectedAttendee: 50000,
    expectedListing: 171,
    expectedTrialAt: Date.parse("2024-02-29T10:15:00Z") / 1000,
    inputPrice: 501,
    inputQuantity: 2,
    interval: "month",
    listing: 171,
    listingAccount: "revenue:171",
    observedAmount: 1202,
    observedInterval: "month",
    observedListing: 171,
    observedStatus: "active",
    observedSubscription: "sub_model_17",
    price: 1202,
    projectionCount: 1,
    quantity: 2,
    rate: 2000,
    requestedAmount: 1202,
    requestedInterval: "month",
    requestedListing: 171,
    requestedSubscription: "sub_model_17",
    subscription: "sub_model_17",
    tax: 200,
    trialAt: Date.parse("2024-02-29T10:15:00Z") / 1000,
  };
  expect(journeys).toEqual(
    ["stored", "edited", "renewed", "cancelled"].map((phase) => ({
      ...plan,
      cancelReturned: phase === "cancelled",
      phase,
      status: phase === "cancelled" ? "canceled" : "active",
    })),
  );
  for (const row of operations.filter((op) =>
    op.attempt.startsWith("joined:"),
  )) {
    expect(row.snapshot).toMatchObject({
      attendeeId: plan.attendee,
      id: plan.booking,
      listingId: plan.listing,
      recurringPrice: plan.price,
      recurringTax: plan.tax,
      subscriptionId: plan.subscription,
    });
  }
});

it("failed checkout retries keep the observed plan and first invoice on one retained booking", async () => {
  const failed = await failedJourneyFacts();
  const first = requireValue(failed[0], "Missing failed checkout join");
  expect(first.attendee).toBeGreaterThan(0);
  expect(first.booking).toBeGreaterThan(0);
  expect(failed).toEqual(
    [1, 2, 3].map((attempt) => ({
      amount: 600,
      attempt,
      attendee: first.attendee,
      authorityReturned: attempt === 1 ? 0 : 600,
      booking: first.booking,
      confirmed: attempt !== 1,
      consumedReference: attempt === 1 ? "" : "pi_failed",
      held: attempt === 1 ? 1 : 0,
      interval: "month",
      listing: 1,
      observedAmount: 600,
      observedInterval: "month",
      observedListing: 1,
      observedReference: "pi_failed",
      observedStatus: "trialing",
      observedSubscription: "sub_failed",
      quantity: 0,
      refundBeforeEnd: 0,
      refundCash: attempt === 1 ? 0 : 600,
      refunds: attempt === 1 ? 0 : 1,
      status: "trialing",
      subscription: "sub_failed",
      tax: 0,
    })),
  );
});

it("retains wrong and repeated provider targets before a later correct read", async () => {
  const reads: PassFacts["reads"] = [];
  const observe = captureRead(reads, "attempt", () => Promise.resolve([]));
  await observe("sub_other");
  await observe("sub_correct");
  await observe("sub_correct");
  expect(reads).toEqual([
    { ordinal: 0, owner: "attempt", target: "sub_other" },
    { ordinal: 1, owner: "attempt", target: "sub_correct" },
    { ordinal: 2, owner: "attempt", target: "sub_correct" },
  ]);
});
