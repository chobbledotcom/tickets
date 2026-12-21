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
import { concatFactTables } from "#scripts/verify-models/data.ts";
import { makeCounter } from "#shared/counter.ts";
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
import type { Operation, PassFacts } from "./renewal-facts.ts";

const WRITE_FAULT = "model renewal write refused";

/** Keep every provider-read argument, even if a later call uses the right id. */
export const captureRead = <Answer>(
  reads: PassFacts["reads"],
  owner: string,
  answer: () => Promise<Answer>,
): ((target: string) => Promise<Answer>) => {
  const ordinal = makeCounter();
  return (target) => {
    // single-assignment-ignore: appends provider read argument to caller list
    reads.push({ ordinal: ordinal.next(), owner, target });
    return answer();
  };
};

const storedRow = async (id: number) =>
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

const changeIdentity = async (change: IdentityChange, row: SubscribedRow) => {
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

export const combinePassFacts = (parts: readonly PassFacts[]): PassFacts =>
  concatFactTables(["invoices", "operations", "reads"], parts);

/** Observe both sides of the real batch. A failed write must preserve both. */
export const observePass = async (
  scenario: RenewalCase,
  row: SubscribedRow,
  pass: RenewalPass,
  index: number,
  write: () => Promise<Operation["report"]> = () =>
    recordObserved(row, pass.observed),
  storedId = row.id,
): Promise<PassFacts> => {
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
  const reads: PassFacts["reads"] = [];
  using _invoices = stub(
    stripeApi,
    "readPaidInvoices",
    captureRead(reads, attempt, () =>
      Promise.resolve(readAnswer(pass.read, invoices)),
    ),
  );
  const { outcome, value } = await runPassWrite(pass.fault, write);
  const after = await storedRow(storedId);
  const next = await ledger(groups);
  return {
    invoices: inputs.map((invoice) => ({
      ...invoice,
      after: next.invoices.get(invoice.expectedGroup) ?? [],
      before: prior.invoices.get(invoice.expectedGroup) ?? [],
    })),
    operations: [
      {
        after,
        attempt,
        before,
        observed: pass.observed,
        otherMoneyUnchanged: equal(prior.other, next.other),
        outcome,
        readStatus: pass.read,
        report: value,
        snapshot: row,
      },
    ],
    reads,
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
  const passes = await mapSequential(
    async ([index, pass]: [number, RenewalPass]) => {
      const row = index === 0 ? first : await storedRow(id);
      return observePass(scenario, row, pass, index, undefined, storedId);
    },
  )([...scenario.passes.entries()]);
  return combinePassFacts(passes);
};
