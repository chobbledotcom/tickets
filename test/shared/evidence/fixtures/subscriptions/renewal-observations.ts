import { equal } from "@std/assert";
import { stub } from "@std/testing/mock";
import { LedgerConflictError } from "#accounting/conflicts.ts";
import { eventGroup, legReference } from "#accounting/refs.ts";
import { selectTransfers } from "#accounting/rows.ts";
import { execute, queryBatch } from "#db/client.ts";
import { notNullGuardFailure } from "#db/query.ts";
import { settings } from "#db/settings.ts";
import { sql, sqlLiteral, sqlName } from "#db/sql.ts";
import {
  getSubscribedRowOrNull,
  type SubscribedRow,
} from "#db/subscriptions.ts";
import { mapSequential } from "#fp";
import type { ProviderRead } from "#payment/provider-read.ts";
import {
  outcomeOf,
  paidInvoice,
  seedBooking,
} from "#scripts/verify-models/subscriptions/environment.ts";
import type { Transfer } from "#shared/ledger/types.ts";
import { requireValue } from "#shared/required-value.ts";
import type { StripePaidInvoice } from "#shared/stripe/schemas.ts";
import { stripeApi } from "#shared/stripe.ts";
import type { OwnerCancel } from "#shared/subscriptions/cancellation.ts";
import {
  type ReportOutcome,
  recordObserved,
} from "#shared/subscriptions/record.ts";
import { withDbFault } from "#test-utils/db-fault.ts";
import type {
  IdentityChange,
  RenewalCase,
  RenewalPass,
} from "./renewal-cases.ts";

/** A concurrent change can leave the snapshot out of date before the write. */
export type RenewalObservation = {
  attempt: string;
  snapshot: SubscribedRow;
  before: SubscribedRow;
  after: SubscribedRow;
  observed: RenewalPass["observed"];
  readStatus: RenewalPass["read"];
  reads: string[];
  outcome: string;
  report: ReportOutcome | OwnerCancel | undefined;
  otherMoneyUnchanged: boolean;
  invoices: {
    attempt: string;
    invoice: string;
    amount: number;
    expectedAt: number;
    expectedGroup: string;
    foreign: boolean;
    reason: string | null;
    cashReference: string;
    saleReference: string;
    vatReference: string;
    before: readonly Transfer[];
    after: readonly Transfer[];
  }[];
};

export const WRITE_FAULT = "Sale insert refused";

export const withSaleInsertFault = <T>(run: () => Promise<T>) =>
  withDbFault(
    sql`CREATE TRIGGER model_sale_fault BEFORE INSERT ON transfers
      WHEN NEW.kind = 'sale'
      BEGIN SELECT RAISE(ABORT, ${sqlLiteral(WRITE_FAULT)}); END`,
    "model_sale_fault",
    run,
  );

export const storedRow = async (id: number) =>
  requireValue(
    await getSubscribedRowOrNull(id),
    `The stored subscription ${id} is absent`,
  );

const invoiceEvidence = async (
  attempt: string,
  invoice: StripePaidInvoice,
) => ({
  amount: invoice.amount_paid,
  attempt,
  cashReference: await legReference(["renewal", invoice.id, "payment"]),
  expectedAt: invoice.status_transitions.paid_at,
  expectedGroup: await eventGroup(["renewal", invoice.id]),
  foreign: invoice.currency !== settings.currency.toLowerCase(),
  invoice: invoice.id,
  reason: invoice.billing_reason,
  saleReference: await legReference(["renewal", invoice.id, "sale"]),
  vatReference: await legReference(["renewal", invoice.id, "vat"]),
});

/** The isolated database holds only synthetic scenarios. An unexpected leg
 * outside the selected groups must not disappear from the comparison. */
const ledger = async (groups: ReadonlySet<string>) => {
  const legs = await selectTransfers(queryBatch);
  return {
    invoices: Map.groupBy(legs, (leg) => leg.eventGroup),
    other: legs.filter((leg) => !groups.has(leg.eventGroup)),
  };
};

export const REJECTED_REQUEST_REFUSAL = {
  reason: "rejected_request",
  status: "invalid",
} as const;

const refusals = {
  invalid: REJECTED_REQUEST_REFUSAL,
  missing: { status: "missing" },
  unavailable: { reason: "timeout", status: "unavailable" },
} as const satisfies Record<
  Exclude<RenewalPass["read"], "found">,
  ProviderRead<never>
>;

export const cancellationRefusalCases = <Flags extends object>(
  prefix: string,
  flags: Flags,
) =>
  Object.values(refusals).map((refusal) => ({
    ...flags,
    refusal,
    scenario: `${prefix}-${refusal.status === "invalid" ? "refused" : refusal.status}`,
  }));

export const stubInvoiceRead = (
  status: RenewalPass["read"],
  invoices: readonly StripePaidInvoice[],
) =>
  stub(stripeApi, "readPaidInvoices", () =>
    Promise.resolve(
      status === "found"
        ? { resource: invoices, status }
        : status === "invalid"
          ? { reason: "mismatched_money" as const, status }
          : refusals[status],
    ),
  );

const numberChange = (
  column: "attendee_id" | "id" | "listing_id",
  current: number,
  increment: number,
) => ({ column, value: current + increment });

export const changeIdentity = async (
  change: IdentityChange,
  row: SubscribedRow,
) => {
  const changes = {
    attendee: numberChange("attendee_id", row.attendeeId, 1),
    id: numberChange("id", row.id, 5000),
    listing: numberChange("listing_id", row.listingId, 1),
    status: { column: "subscription_status", value: "canceled" },
    subscription: {
      column: "subscription_id",
      value: `${row.subscriptionId}_replacement`,
    },
  } as const;
  const { column, value } = changes[change];
  await execute(
    sql`UPDATE listing_attendees SET ${sqlName(column)} = ${value} WHERE id = ${row.id}`,
  );
  return change === "id" ? changes.id.value : row.id;
};

type WriteResult<T> = { outcome: string; value: T | undefined };

const runPassWrite = <T>(fault: boolean, write: () => Promise<T>) => {
  const run = () =>
    outcomeOf<WriteResult<T>>(
      async () => ({ outcome: "returned", value: await write() }),
      [
        [
          (error) =>
            error instanceof LedgerConflictError &&
            error.message.endsWith("stored leg differs in amount"),
          { outcome: "ledger_conflict", value: undefined },
        ],
        [
          (error) => notNullGuardFailure(error, "listing_attendees.listing_id"),
          { outcome: "booking_fence", value: undefined },
        ],
        [
          (error) =>
            error instanceof Error && error.message.includes(WRITE_FAULT),
          { outcome: "write_fault", value: undefined },
        ],
      ],
    );
  return fault ? withSaleInsertFault(run) : run();
};

/** Observe both sides of the real batch. A failed write must preserve both. */
export const observePass = async (
  scenario: RenewalCase,
  row: SubscribedRow,
  pass: RenewalPass,
  index: number,
  write: () => Promise<ReportOutcome | OwnerCancel> = () =>
    recordObserved(row, pass.observed),
  storedId = row.id,
): Promise<RenewalObservation> => {
  const attempt = `${scenario.name}:${index}`;
  const invoices = pass.invoices.map((input) => {
    const supplied = paidInvoice(
      `in_${scenario.name}_${input.id}`,
      input.amount,
    );
    return {
      ...supplied,
      billing_reason: input.reason,
      currency: input.foreign === true ? "model_foreign" : supplied.currency,
      status_transitions: {
        paid_at: input.paidAt ?? supplied.status_transitions.paid_at,
      },
    };
  });
  const inputs = await Promise.all(
    invoices.map((invoice) => invoiceEvidence(attempt, invoice)),
  );
  const groups = new Set(inputs.map((invoice) => invoice.expectedGroup));
  const before = await storedRow(storedId);
  const prior = await ledger(groups);
  using invoiceRead = stubInvoiceRead(pass.read, invoices);
  const { outcome, value } = await runPassWrite(pass.fault, write);
  const after = await storedRow(storedId);
  const next = await ledger(groups);
  return {
    after,
    attempt,
    before,
    invoices: inputs.map((invoice) => ({
      ...invoice,
      after: next.invoices.get(invoice.expectedGroup) ?? [],
      before: prior.invoices.get(invoice.expectedGroup) ?? [],
    })),
    observed: pass.observed,
    otherMoneyUnchanged: equal(prior.other, next.other),
    outcome,
    readStatus: pass.read,
    reads: invoiceRead.calls.map(({ args }) => args[0]),
    report: value,
    snapshot: row,
  };
};

export const observeCase = async (scenario: RenewalCase, position: number) => {
  const id = position * 2 + 1;
  await seedBooking({
    attendeeId: id,
    id,
    listingId: id,
    plan: {
      amount: scenario.price,
      id: `sub_${scenario.name}`,
      interval: "month",
      status: "trialing",
      tax: scenario.tax,
    },
    quantity: 1,
  });
  await seedBooking({
    attendeeId: id + 1,
    id: id + 10000,
    listingId: id + 1,
    quantity: 1,
  });
  const first = await storedRow(id);
  const storedId = scenario.change
    ? await changeIdentity(scenario.change, first)
    : id;
  return mapSequential(async ([index, pass]: [number, RenewalPass]) => {
    const row = index === 0 ? first : await storedRow(id);
    return observePass(scenario, row, pass, index, undefined, storedId);
  })([...scenario.passes.entries()]);
};
