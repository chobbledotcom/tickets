/** Execute owner cancellation and the guarded SQL against real stored plans. */
import { execute, queryAll } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import { getSubscribedRowOrNull, statusWrite } from "#db/subscriptions.ts";
import { mapSequential } from "#fp";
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
import type {
  CancellationFacts,
  CancellationTransfer,
} from "./cancellation-facts.ts";
import {
  invokeOwnerCancellation,
  type OwnerAttemptResult,
  type OwnerCase,
  type OwnerProbe,
  type OwnerSnapshot,
  prepareOwnerSnapshot,
  withOwnerProvider,
} from "./cancellation-owner-fixture.ts";
import { cancellationRefusalCases } from "./cancellation-support.ts";

const statuses = SubscriptionStatusSchema.options;
const lives = statuses.filter(
  (status) => SUBSCRIPTION_NODE_OF[status] === "live",
);

const ownerCase = (
  sample: OwnerCase,
): Promise<CancellationFacts["owners"][number]> =>
  withSubscriptionDb(async () => {
    const snapshot = await prepareOwnerSnapshot(sample);
    return withOwnerProvider(sample, async (probe) => {
      const result = await invokeOwnerCancellation(snapshot.row, sample);
      return ownerReadback(sample, snapshot, probe, result);
    });
  });

const ownerReadback = async (
  sample: OwnerCase,
  snapshot: OwnerSnapshot,
  probeCell: OwnerProbe,
  result: OwnerAttemptResult,
): Promise<CancellationFacts["owners"][number]> => {
  const probe = probeCell.get();
  const { row, before, storedId } = snapshot;
  const { answer, threw } = result;
  const after = requireValue(
    await getSubscribedRowOrNull(storedId),
    "Owner after row missing",
  );
  const transfers = await queryAll<CancellationTransfer>(
    sql`SELECT amount, kind, event_group AS eventGroup
          FROM transfers ORDER BY event_group, kind`,
  );
  return {
    ...probe,
    after: after.subscriptionStatus,
    answer,
    attempt: 1,
    attendeeId: after.attendeeId,
    before: before.subscriptionStatus,
    bookingId: after.id,
    identityCurrent:
      before.id === row.id &&
      before.attendeeId === row.attendeeId &&
      before.listingId === row.listingId &&
      before.subscriptionId === row.subscriptionId,
    listingId: after.listingId,
    planKept:
      after.attendeeId === before.attendeeId &&
      after.listingId === before.listingId &&
      after.recurringPrice === before.recurringPrice &&
      after.recurringTax === before.recurringTax &&
      after.subscriptionId === before.subscriptionId &&
      after.recurringInterval === before.recurringInterval,
    quantity: after.quantity,
    scenario: sample.scenario,
    subscriptionId: row.subscriptionId,
    threw,
    transfers,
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
  { cancelRefused: true, scenario: "owner-read-live", status: "past_due" },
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

export const ownerFacts = () => mapSequential(ownerCase)(OWNER_CASES);

type GuardInput = {
  id: number;
  snapshot: SubscriptionStatus;
  before: SubscriptionStatus;
  target: SubscriptionStatus;
};

/** A zero-row UPDATE is an observed refusal, not an exception. */
const guardedWrite = async ({
  id,
  snapshot,
  before,
  target,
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
  const stored = requireValue(
    await getSubscribedRowOrNull(id),
    "Guard readback missing",
  );
  return {
    affected: result.rowsAffected,
    after: stored.subscriptionStatus,
    before,
    snapshot,
    target,
  };
};

const GUARD_CASES = lives
  .flatMap((snapshot) =>
    statuses.flatMap((before) =>
      statuses.map((target) => ({ before, snapshot, target })),
    ),
  )
  .map((entry, index) => ({ ...entry, id: index + 1 }));

/** Every live snapshot, concurrent stored status and target runs SQL. */
export const guardedWriteFacts = () =>
  withSubscriptionDb(() => mapSequential(guardedWrite)(GUARD_CASES));
