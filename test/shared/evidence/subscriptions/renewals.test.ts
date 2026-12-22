// test-groups: run-alone
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { mapSequential, once } from "#fp";
import {
  MODEL_TIME,
  withSubscriptionDb,
} from "#scripts/verify-models/subscriptions/environment.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  failedJourneyFacts,
  observeJourney,
} from "#test/shared/evidence/fixtures/subscriptions/journey.ts";
import {
  arithmeticFacts,
  RENEWAL_CASES,
  type RenewalCase,
} from "#test/shared/evidence/fixtures/subscriptions/renewal-cases.ts";
import { observeCase } from "#test/shared/evidence/fixtures/subscriptions/renewal-observations.ts";
import { assertRenewals, taxShare } from "./renewal-laws.ts";

const clean = once(() =>
  withSubscriptionDb(async () => {
    const cases = await mapSequential(
      ([index, example]: [number, RenewalCase]) => observeCase(example, index),
    )([...RENEWAL_CASES.entries()]);
    const journey = await observeJourney();
    const operations = [...cases.flat(), ...journey.operations];
    const invoices = operations.flatMap((op) => op.invoices);
    return { invoices, journey, operations };
  }),
);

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
  const { operations, invoices } = await clean();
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
  for (const { reads, snapshot } of operations)
    expect(reads).toEqual([snapshot.subscriptionId]);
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
  assertRenewals((await clean()).operations);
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

it("one plan survives listing edits, renewal, and owner cancellation", async () => {
  const { journey } = await clean();
  const { cancelTargets, journeys, observed, operations } = journey;
  expect(cancelTargets).toEqual(["sub_model_17"]);
  const first = requireValue(journeys[0], "Missing joined plan");
  expect(first.row.id).toBeGreaterThan(0);
  const plan = {
    attendeeId: 50000,
    id: first.row.id,
    listingId: 171,
    quantity: 2,
    recurringInterval: "month",
    recurringPrice: 1202,
    recurringTax: 200,
    subscriptionId: "sub_model_17",
  };
  expect(observed).toMatchObject({
    example: { now: "2024-01-31T10:15:00Z", price: 501, quantity: 2 },
    request: {
      interval: "month",
      metadataListing: 171,
      recurringAmount: 1202,
      subscriptionRead: "sub_model_17",
      trialEnd: Date.parse("2024-02-29T10:15:00Z") / 1000,
    },
    start: {
      amount: 1202,
      id: "sub_model_17",
      interval: "month",
      listingId: 171,
      status: "active",
    },
  });
  expect(journeys).toEqual(
    ["stored", "edited", "renewed", "cancelled"].map((phase) => ({
      phase,
      projectionCount: 1,
      row: {
        ...plan,
        subscriptionStatus: phase === "cancelled" ? "canceled" : "active",
      },
    })),
  );
  expect(operations.map((op) => op.report)).toEqual(["recorded", "cancelled"]);
  for (const operation of operations)
    expect(operation.snapshot).toMatchObject(plan);
});

it("failed checkout retries keep the observed plan and first invoice on one retained booking", async () => {
  const { deliveries, observed } = await failedJourneyFacts();
  const first = requireValue(
    deliveries[0]?.projection,
    "Missing failed checkout join",
  );
  expect(first.attendeeId).toBeGreaterThan(0);
  expect(first.id).toBeGreaterThan(0);
  expect(observed).toMatchObject({
    paymentReference: "pi_failed",
    start: {
      amount: 600,
      id: "sub_failed",
      interval: "month",
      listingId: 1,
      status: "trialing",
    },
  });
  expect(deliveries.map((delivery) => delivery.attempt)).toEqual([1, 2, 3]);
  for (const { attempt, probe, projection, stored } of deliveries) {
    expect(projection).toEqual({
      attendeeId: first.attendeeId,
      id: first.id,
      listingId: 1,
      quantity: 0,
      recurringInterval: "month",
      recurringPrice: 600,
      recurringTax: 0,
      subscriptionId: "sub_failed",
      subscriptionStatus: "trialing",
    });
    expect(probe).toMatchObject({
      confirmed: attempt !== 1,
      refundBeforeEnd: 0,
      refundReference: attempt === 1 ? "" : "pi_failed",
      refunds: attempt === 1 ? 0 : 1,
    });
    expect(stored).toMatchObject({
      authorityReturned: attempt === 1 ? 0 : 600,
      held: attempt === 1 ? 1 : 0,
      refundCash: attempt === 1 ? 0 : 600,
    });
  }
});
