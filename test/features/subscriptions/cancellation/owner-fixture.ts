/** Owner cancellation and guarded writes against real stored plans. */
import { stub } from "@std/testing/mock";
import { execute, queryAll } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import {
  cancelOwnerSubscription,
  type OwnerCancel,
} from "#features/subscriptions/cancellation.ts";
import { type SubscribedRow, statusWrite } from "#features/subscriptions/db.ts";
import {
  SUBSCRIPTION_NODE_OF,
  type SubscriptionStatus,
  SubscriptionStatusSchema,
} from "#features/subscriptions/plan.ts";
import { mapSequential } from "#fp";
import type { ProviderRead } from "#payment/provider-read.ts";
import {
  outcomeOf,
  paidInvoice,
  providerSubscription,
  seedBooking,
  seedBookingParents,
  withModelDb,
} from "#scripts/verify-models/fixtures/db.ts";
import { stateCell } from "#shared/fp/cells.ts";
import { stripeApi } from "#shared/stripe/index.ts";
import type { IdentityChange } from "#test/features/subscriptions/renewals/cases.ts";
import {
  cancellationRefusalCases,
  changeIdentity,
  REJECTED_REQUEST_REFUSAL,
  storedRow,
  WRITE_FAULT,
  withSaleInsertFault,
} from "#test/features/subscriptions/renewals/observations.ts";

const statuses = SubscriptionStatusSchema.options;
const OWNER_START = {
  amount: 600,
  id: "sub_owner",
  interval: "month",
  listingId: 1,
  status: "active",
} as const;

type OwnerCase = {
  scenario: string;
  status?: SubscriptionStatus;
  cancelRefused?: boolean;
  readRefused?: boolean;
  invoiceRefused?: boolean;
  noRenewals?: boolean;
  refusal?: ProviderRead<never>;
  ledgerFault?: boolean;
  change?: IdentityChange;
};

const expectedOwnerFailure = (error: unknown, sample: OwnerCase): boolean => {
  if (sample.ledgerFault) return String(error).includes(WRITE_FAULT);
  return (
    sample.change !== undefined &&
    sample.change !== "status" &&
    String(error).includes(
      "NOT NULL constraint failed: listing_attendees.listing_id",
    )
  );
};

const cancel = async (sample: OwnerCase, row: SubscribedRow) => {
  const refusal = sample.refusal ?? REJECTED_REQUEST_REFUSAL;
  const observed = stateCell<SubscriptionStatus | "unread">("unread");
  const reply = async (id: string, refused: boolean | undefined) => {
    if (refused) return refusal;
    const status = sample.status ?? "canceled";
    observed.write(status);
    return {
      resource: providerSubscription({ ...OWNER_START, id, status }),
      status: "found" as const,
    };
  };
  using cancellation = stub(stripeApi, "cancelSubscription", (id) =>
    reply(id, sample.cancelRefused),
  );
  using read = stub(stripeApi, "readSubscription", (id) =>
    reply(id, sample.readRefused),
  );
  const invoices = sample.noRenewals
    ? []
    : [paidInvoice("in_final_a"), paidInvoice("in_final_b")];
  using paid = stub(stripeApi, "readPaidInvoices", () =>
    Promise.resolve(
      sample.invoiceRefused
        ? refusal
        : { resource: invoices, status: "found" as const },
    ),
  );
  const run = () =>
    outcomeOf<OwnerCancel | "threw">(
      () => cancelOwnerSubscription(row),
      [[(error) => expectedOwnerFailure(error, sample), "threw"]],
    );
  const answer = sample.ledgerFault
    ? await withSaleInsertFault(run)
    : await run();
  const invoicesRead = paid.calls.length > 0 && !sample.invoiceRefused;
  return {
    answer,
    cancellations: cancellation.calls.map(({ args }) => args[0]),
    finalInvoices: invoicesRead ? invoices.length : 0,
    invoicesRead,
    invoiceTargets: paid.calls.map(({ args }) => args[0]),
    observed: observed.get(),
    reads: read.calls.map(({ args }) => args[0]),
  };
};

const ownerCase = (sample: OwnerCase) =>
  withModelDb(async () => {
    await seedBooking({
      attendeeId: 1,
      id: 1,
      listingId: 1,
      plan: { ...OWNER_START, tax: 0 },
      quantity: 1,
    });
    const snapshot = await storedRow(1);
    if (sample.change === "attendee" || sample.change === "listing")
      await seedBookingParents(2, 2);
    const id = sample.change
      ? await changeIdentity(sample.change, snapshot)
      : 1;
    const before = await storedRow(id);
    const result = await cancel(sample, snapshot);
    const after = await storedRow(id);
    const transfers = await queryAll<{
      amount: number;
      eventGroup: string;
      kind: string;
    }>(sql`SELECT amount, kind, event_group AS eventGroup
          FROM transfers ORDER BY event_group, kind`);
    return {
      ...result,
      after,
      before,
      scenario: sample.scenario,
      snapshot,
      transfers,
    };
  });

const replacementChanges = [
  "attendee",
  "listing",
  "subscription",
  "id",
] as const;

/** Exercise each identity check with and without a final payment. */
const replacementCases = (noRenewals: boolean): OwnerCase[] =>
  replacementChanges.map((change) => ({
    change,
    noRenewals,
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
const guardedWrite = async ({ id, snapshot, before, target }: GuardInput) => {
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
  const row = await storedRow(id);
  const statement = statusWrite(
    { ...row, subscriptionStatus: snapshot },
    target,
  );
  const result = await execute(statement);
  const stored = await storedRow(id);
  return {
    affected: result.rowsAffected,
    after: stored.subscriptionStatus,
    before,
    snapshot,
    target,
  };
};

/** Every live snapshot, concurrent stored status and target runs SQL. */
export const guardedWriteFacts = () =>
  withModelDb(() => {
    const cases = statuses
      .filter((status) => SUBSCRIPTION_NODE_OF[status] === "live")
      .flatMap((snapshot) =>
        statuses.flatMap((before) =>
          statuses.map((target) => ({ before, snapshot, target })),
        ),
      )
      .map((entry, index) => ({ ...entry, id: index + 1 }));
    return mapSequential(guardedWrite)(cases);
  });
