/** Execute owner cancellation and the guarded SQL against real stored plans. */
import { execute, queryAll } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import { getSubscribedRowOrNull, statusWrite } from "#db/subscriptions.ts";
import { once } from "#fp";
import type {
  CancellationFacts,
  CancellationFault,
} from "#scripts/verify-models/subscriptions/cancellation-facts.ts";
import {
  invokeOwnerCancellation,
  type OwnerAttemptResult,
  type OwnerCase,
  type OwnerProbe,
  type OwnerSnapshot,
  prepareOwnerSnapshot,
  withOwnerProvider,
} from "#scripts/verify-models/subscriptions/cancellation-owner-fixture.ts";
import {
  cancellationInvoiceEvidence,
  cancellationLedgerSummary,
  cancellationProbeFacts,
  cancellationRefusalCases,
} from "#scripts/verify-models/subscriptions/cancellation-support.ts";
import {
  seedBooking,
  withSubscriptionDb,
} from "#scripts/verify-models/subscriptions/environment.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  SUBSCRIPTION_NODE_OF,
  type SubscriptionStatus,
  SubscriptionStatusSchema,
} from "#shared/subscriptions/plan.ts";

const statuses = SubscriptionStatusSchema.options;
const lives = statuses.filter(
  (status) => SUBSCRIPTION_NODE_OF[status] === "live",
);

const ownerCase = (
  sample: OwnerCase,
  fault: CancellationFault,
): Promise<CancellationFacts["owners"][number]> =>
  withSubscriptionDb(async () => {
    const snapshot = await prepareOwnerSnapshot(sample);
    return withOwnerProvider(sample, fault, async (probe) => {
      const result = await invokeOwnerCancellation(snapshot.row, sample, fault);
      return ownerReadback(sample, snapshot, probe, result);
    });
  });

const ownerReadback = async (
  sample: OwnerCase,
  snapshot: OwnerSnapshot,
  probe: OwnerProbe,
  result: OwnerAttemptResult,
): Promise<CancellationFacts["owners"][number]> => {
  const { row, before, storedId } = snapshot;
  const { observed, invoicesRead } = probe;
  const { answer, threw } = result;
  const after = requireValue(
    await getSubscribedRowOrNull(storedId),
    "Owner after row missing",
  );
  const legs = await queryAll<{
    amount: number;
    kind: string;
    event_group: string;
  }>(sql`SELECT amount, kind, event_group FROM transfers`);
  const first = await cancellationInvoiceEvidence(legs, "in_final_a");
  const second = await cancellationInvoiceEvidence(legs, "in_final_b");
  const payment = cancellationLedgerSummary(legs, "payment");
  return {
    ...cancellationProbeFacts(probe),
    after: after.subscriptionStatus,
    answer,
    attempt: 1,
    attendeeId: after.attendeeId,
    before: before.subscriptionStatus,
    bookingId: after.id,
    cash: payment.cash,
    finalInvoices: probe.finalInvoices,
    firstCash: first.cash,
    firstGroup: first.group,
    firstInvoice: first.invoice,
    firstLegs: first.legs,
    identityCurrent: sample.change === undefined || sample.change === "status",
    invoicesRead,
    legs: legs.length,
    listingId: after.listingId,
    observed,
    planKept:
      after.recurringPrice === before.recurringPrice &&
      after.recurringTax === before.recurringTax &&
      after.subscriptionId === before.subscriptionId &&
      after.recurringInterval === before.recurringInterval,
    quantity: after.quantity,
    scenario: sample.scenario,
    secondCash: second.cash,
    secondGroup: second.group,
    secondInvoice: second.invoice,
    secondLegs: second.legs,
    subscriptionId: row.subscriptionId,
    threw,
  };
};

const replacementChanges = [
  "attendee",
  "listing",
  "subscription",
  "id",
] as const;

/** The same replaced fences, with and without paid renewal invoices. */
const replacementCases = (noRenewals: boolean): OwnerCase[] =>
  replacementChanges.map((change) => ({
    change,
    ...(noRenewals ? { noRenewals: true } : {}),
    scenario: noRenewals
      ? `owner-no-renewals-replaced-${change}`
      : `owner-replaced-${change}`,
  }));

const OWNER_CASES: readonly OwnerCase[] = [
  { scenario: "owner-final" },
  { noRenewals: true, scenario: "owner-no-renewals" },
  ...replacementCases(true),
  { cancelRefused: true, scenario: "owner-read-ended" },
  ...cancellationRefusalCases("owner-both", {
    cancelRefused: true,
    readRefused: true,
  }),
  ...cancellationRefusalCases("owner-invoice", { invoiceRefused: true }),
  { ledgerFault: true, scenario: "owner-ledger-fault" },
  { change: "status", scenario: "owner-stale-status", status: "trialing" },
  ...replacementCases(false),
  ...statuses.map((status) => ({
    scenario: `owner-observed-${status}`,
    status,
  })),
];

/** The one owner scenario each owner-side fault changes. */
/* jscpd:ignore-start -- static data, not code */
const OWNER_FAULT_SCENARIO: Partial<Record<CancellationFault, string>> = {
  "cancelled-answer-on-live-row": "owner-final",
  "local-end-without-money": "owner-ledger-fault",
  "wrong-cancellation-identity": "owner-final",
  "wrong-owner-invoice-read": "owner-final",
  "wrong-owner-subscription-read": "owner-read-ended",
  "zero-renewal-identity-bypass": "owner-no-renewals-replaced-subscription",
};
/* jscpd:ignore-end */

const cleanOwnerFacts = once(async (): Promise<CancellationFacts["owners"]> => {
  const facts: CancellationFacts["owners"] = [];
  for (const sample of OWNER_CASES) facts.push(await ownerCase(sample, "none"));
  return facts;
});

/* jscpd:ignore-start -- per-owner fault-injection lookup matching cancellation-checkout */
export const ownerFacts = async (
  fault: CancellationFault,
): Promise<CancellationFacts["owners"]> => {
  const clean = structuredClone(await cleanOwnerFacts());
  const targetScenario = OWNER_FAULT_SCENARIO[fault];
  if (targetScenario === undefined) return clean;
  const sample = requireValue(
    OWNER_CASES.find((entry) => entry.scenario === targetScenario),
    `Missing owner case for fault: ${fault}`,
  );
  const replacement = await ownerCase(sample, fault);
  /* jscpd:ignore-end */
  return clean.map((fact) =>
    fact.scenario === targetScenario ? replacement : fact,
  );
};

type GuardInput = {
  id: number;
  snapshot: SubscriptionStatus;
  before: SubscriptionStatus;
  target: SubscriptionStatus;
  fault: CancellationFault;
};

/** A zero-row UPDATE is an observed refusal, not an exception. */
const guardedWrite = async ({
  id,
  snapshot,
  before,
  target,
  fault,
}: GuardInput): Promise<CancellationFacts["writes"][number]> => {
  await seedBooking({
    attendeeId: 1,
    id,
    listingId: 1,
    plan: {
      amount: 600,
      id: `sub_guard_${id}`,
      interval: "month",
      status: before,
      tax: 0,
    },
    quantity: 0,
  });
  const row = requireValue(
    await getSubscribedRowOrNull(id),
    "Guard row missing",
  );
  const statement = statusWrite(
    { ...row, subscriptionStatus: snapshot },
    target,
  );
  const result = await execute(statement);
  if (
    fault === "stale-overwrite" &&
    snapshot === "active" &&
    before === "canceled" &&
    target === "active"
  )
    await execute(
      sql`UPDATE listing_attendees SET subscription_status = ${target} WHERE id = ${id}`,
    );
  const stored = requireValue(
    await getSubscribedRowOrNull(id),
    "Guard readback missing",
  );
  return {
    affected: result.rowsAffected,
    after: stored.subscriptionStatus,
    attempt: 1,
    before,
    scenario: `guard-${id}`,
    snapshot,
    target,
  };
};

const runGuardedWriteFacts = (
  fault: CancellationFault,
): Promise<CancellationFacts["writes"]> =>
  withSubscriptionDb(async () => {
    const facts: CancellationFacts["writes"] = [];
    let id = 0;
    for (const snapshot of lives)
      for (const before of statuses)
        for (const target of statuses) {
          id++;
          facts.push(
            await guardedWrite({ before, fault, id, snapshot, target }),
          );
        }
    return facts;
  });

const cleanWriteFacts = once(() => runGuardedWriteFacts("none"));

/** Every live snapshot, concurrent stored status, and requested status runs SQL. */
export const guardedWriteFacts = async (
  fault: CancellationFault,
): Promise<CancellationFacts["writes"]> =>
  fault === "stale-overwrite"
    ? runGuardedWriteFacts(fault)
    : structuredClone(await cleanWriteFacts());
