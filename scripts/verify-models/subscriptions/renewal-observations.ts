import { stub } from "@std/testing/mock";
import { LedgerConflictError } from "#accounting/conflicts.ts";
import { eventGroup, legReference } from "#accounting/refs.ts";
import { byColumnIn, selectTransfers } from "#accounting/rows.ts";
import { execute, queryBatch, queryOnePrimary } from "#db/client.ts";
import { notNullGuardFailure } from "#db/query.ts";
import { settings } from "#db/settings.ts";
import { sql, sqlLiteral, sqlName } from "#db/sql.ts";
import { getSubscribedRowOrNull, type LiveRow } from "#db/subscriptions.ts";
import { mapSequential } from "#fp";
import type { ProviderRead } from "#payment/provider-read.ts";
import { makeCounter } from "#shared/counter.ts";
import type { Transfer } from "#shared/ledger/types.ts";
import { requireValue } from "#shared/required-value.ts";
import type { StripePaidInvoice } from "#shared/stripe/schemas.ts";
import { stripeApi } from "#shared/stripe.ts";
import { recordObserved } from "#shared/subscriptions/record.ts";
import { outcomeOf, paidInvoice, seedBooking } from "./environment.ts";
import type {
  IdentityChange,
  RenewalCase,
  RenewalPass,
} from "./renewal-cases.ts";
import type { RenewalFacts } from "./renewal-facts.ts";

const WRITE_FAULT = "model renewal write refused";

/** Keep every provider-read argument, even if a later call uses the right id. */
export const captureRead = <Answer>(
  reads: RenewalFacts["reads"],
  kind: "renewal",
  owner: string,
  answer: () => Promise<Answer>,
): ((target: string) => Promise<Answer>) => {
  const ordinal = makeCounter();
  return (target) => {
    // single-assignment-ignore: appends provider read argument to caller list
    reads.push({ kind, ordinal: ordinal.next(), owner, target });
    return answer();
  };
};

/** This row can disappear when a merge replaces its booking identity. */
type CurrentRow = {
  attendee_id: number;
  id: number;
  listing_id: number;
  subscription_id: string;
  subscription_status: string;
};

const currentRowOrNull = (id: number): Promise<CurrentRow | null> =>
  queryOnePrimary(
    sql`SELECT booking.id, booking.attendee_id, booking.listing_id,
            booking.subscription_id, booking.subscription_status
       FROM listing_attendees AS booking WHERE booking.id = ${id}`,
  );

/** Blank role values mean no leg of that kind. Counts retain duplicates. */
const roleSummary = (legs: readonly Transfer[], kind: string) => {
  const matches = legs.filter((leg) => leg.kind === kind);
  const first = matches[0];
  return {
    amount: matches.reduce((amount, leg) => amount + leg.amount, 0),
    count: matches.length,
    destination: first
      ? `${first.destination.type}:${first.destination.id}`
      : "",
    paidAt: first ? Date.parse(first.occurredAt) / 1000 : 0,
    reference: first?.reference ?? "",
    source: first ? `${first.source.type}:${first.source.id}` : "",
  };
};

const snapshotOf = (
  scenario: string,
  attempt: string,
  when: string,
  invoice: RenewalFacts["invoices"][number],
  allLegs: readonly Transfer[],
): RenewalFacts["snapshots"][number] => {
  const legs = allLegs.filter(
    (leg) => leg.eventGroup === invoice.expectedGroup,
  );
  const cash = roleSummary(legs, "payment");
  const sale = roleSummary(legs, "sale");
  const vat = roleSummary(legs, "vat");
  return {
    attempt,
    cashAmount: cash.amount,
    cashCount: cash.count,
    cashDestination: cash.destination,
    cashPaidAt: cash.paidAt,
    cashReference: cash.reference,
    cashSource: cash.source,
    eventGroup: legs[0]?.eventGroup ?? "",
    invoice: invoice.invoice,
    otherCount: legs.length - cash.count - sale.count - vat.count,
    saleAmount: sale.amount,
    saleCount: sale.count,
    saleDestination: sale.destination,
    salePaidAt: sale.paidAt,
    saleReference: sale.reference,
    saleSource: sale.source,
    scenario,
    vatAmount: vat.amount,
    vatCount: vat.count,
    vatDestination: vat.destination,
    vatPaidAt: vat.paidAt,
    vatReference: vat.reference,
    vatSource: vat.source,
    when,
  };
};

const invoiceEvidence = async (
  scenario: RenewalCase,
  attempt: string,
  row: LiveRow,
  invoices: readonly StripePaidInvoice[],
): Promise<RenewalFacts["invoices"]> =>
  Promise.all(
    invoices.map(async (invoice) => ({
      amount: invoice.amount_paid,
      attempt,
      attendee: `attendee:${row.attendeeId}`,
      cashReference: await legReference(["renewal", invoice.id, "payment"]),
      expectedAt: invoice.status_transitions.paid_at,
      expectedGroup: await eventGroup(["renewal", invoice.id]),
      foreign: invoice.currency !== settings.currency.toLowerCase(),
      invoice: invoice.id,
      listing: `revenue:${row.listingId}`,
      price: scenario.price,
      reason: invoice.billing_reason ?? "",
      saleReference: await legReference(["renewal", invoice.id, "sale"]),
      tax: scenario.tax,
      vatReference: await legReference(["renewal", invoice.id, "vat"]),
    })),
  );

const readAnswer = (
  status: RenewalPass["read"],
  invoices: readonly StripePaidInvoice[],
): ProviderRead<readonly StripePaidInvoice[]> => {
  switch (status) {
    case "found":
      return { resource: invoices, status };
    case "missing":
      return { status };
    case "invalid":
      return { reason: "mismatched_money", status };
    case "unavailable":
      return { reason: "timeout", status };
  }
};

const numberChange = (
  column: "attendee_id" | "id" | "listing_id",
  current: number,
  increment: number,
) => ({ column, value: current + increment });

const changeIdentity = async (
  change: IdentityChange,
  row: LiveRow,
): Promise<void> => {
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
};

const setWriteFault = (): Promise<unknown> =>
  execute(
    sql`CREATE TRIGGER model_renewal_fault BEFORE INSERT ON transfers
   WHEN NEW.kind = 'sale'
   BEGIN SELECT RAISE(ABORT, ${sqlLiteral(WRITE_FAULT)}); END`,
  );

const runPassWrite = async <T>(
  fault: boolean,
  write: () => Promise<T>,
): Promise<{ outcome: string; value: T | undefined }> => {
  if (fault) await setWriteFault();
  try {
    return await outcomeOf<{ outcome: string; value: T | undefined }>(
      async () => ({ outcome: "returned", value: await write() }),
      [
        [
          (error) => error instanceof LedgerConflictError,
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
  } finally {
    if (fault) await execute(sql`DROP TRIGGER model_renewal_fault`);
  }
};

export type PassFacts = Pick<
  RenewalFacts,
  "expectedInvoices" | "invoices" | "operations" | "reads" | "snapshots"
>;

export const combinePassFacts = (parts: readonly PassFacts[]): PassFacts => {
  const collect = <Key extends keyof PassFacts>(
    key: Key,
  ): PassFacts[Key][number][] => parts.flatMap((part) => part[key]);
  return {
    expectedInvoices: collect("expectedInvoices"),
    invoices: collect("invoices"),
    operations: collect("operations"),
    reads: collect("reads"),
    snapshots: collect("snapshots"),
  };
};

/** The snapshots surround the actual recordObserved call and its one atomic batch. */
export const observePass = async <T = undefined>(
  scenario: RenewalCase,
  row: LiveRow,
  pass: RenewalPass,
  index: number,
  write?: () => Promise<T>,
): Promise<PassFacts & { value: T | undefined }> => {
  const attempt = `${scenario.name}:${index}`;
  const expectedInvoices = pass.invoices.map((invoice) => ({
    attempt,
    invoice: `in_${scenario.name}_${invoice.id}`,
  }));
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
  const inputs = await invoiceEvidence(scenario, attempt, row, invoices);
  const readLegs = () =>
    selectTransfers(
      queryBatch,
      byColumnIn(
        "eventGroup",
        inputs.map((invoice) => invoice.expectedGroup),
      ),
    );
  const before = await currentRowOrNull(row.id);
  const beforeLegs = await readLegs();
  const reads: RenewalFacts["reads"] = [];
  using _invoices = stub(
    stripeApi,
    "readPaidInvoices",
    captureRead(reads, "renewal", attempt, () =>
      Promise.resolve(readAnswer(pass.read, invoices)),
    ),
  );
  const runWrite = async (): Promise<T | undefined> => {
    if (write !== undefined) return await write();
    await recordObserved(row, pass.observed);
    return;
  };
  const { outcome, value } = await runPassWrite(pass.fault, runWrite);
  const after = await currentRowOrNull(row.id);
  const afterLegs = await readLegs();
  const operation: RenewalFacts["operations"][number] = {
    afterStatus: after?.subscription_status ?? "",
    attempt,
    beforeStatus: before?.subscription_status ?? "",
    fault: pass.fault,
    index,
    observed: pass.observed,
    outcome,
    readStatus: pass.read,
    scenario: scenario.name,
    snapshotAttendee: row.attendeeId,
    snapshotId: row.id,
    snapshotListing: row.listingId,
    snapshotStatus: row.subscriptionStatus,
    snapshotSubscription: row.subscriptionId,
    storedAttendee: before?.attendee_id ?? 0,
    storedId: before?.id ?? 0,
    storedListing: before?.listing_id ?? 0,
    storedSubscription: before?.subscription_id ?? "",
  };
  return {
    expectedInvoices,
    invoices: inputs,
    operations: [operation],
    reads,
    snapshots: inputs.flatMap((invoice) => [
      snapshotOf(scenario.name, attempt, "before", invoice, beforeLegs),
      snapshotOf(scenario.name, attempt, "after", invoice, afterLegs),
    ]),
    value,
  };
};

export const observeCase = async (
  scenario: RenewalCase,
  position: number,
): Promise<PassFacts & Pick<RenewalFacts, "scenarios">> => {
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
  const first = requireValue(
    await getSubscribedRowOrNull(id),
    "Seeded subscription is absent",
  );
  if (scenario.change) await changeIdentity(scenario.change, first);
  const initial = await currentRowOrNull(id);
  const passes = await mapSequential(
    async ([index, pass]: [number, RenewalPass]) => {
      const row = scenario.change
        ? first
        : requireValue(
            await getSubscribedRowOrNull(id),
            "Subscription disappeared before retry",
          );
      return await observePass(scenario, row, pass, index);
    },
  )([...scenario.passes.entries()]);
  return {
    ...combinePassFacts(passes),
    scenarios: [
      {
        initialStatus: initial?.subscription_status ?? "",
        scenario: scenario.name,
        steps: scenario.passes.length,
      },
    ],
  };
};
