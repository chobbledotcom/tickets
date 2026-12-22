import { expect } from "@std/expect";
import { liveStatus } from "#test/shared/evidence/fixtures/subscriptions/records-facts.ts";
import type { RenewalObservation } from "#test/shared/evidence/fixtures/subscriptions/renewal-observations.ts";
import { roundedRatio } from "#test/shared/rounded-ratio.ts";

export const taxShare = (amount: number, tax: number, price: number) =>
  Number(roundedRatio(BigInt(amount) * BigInt(tax), BigInt(price)));

/** Check each account, reference, paid time and amount before conservation. */
const assertMoney = (
  invoice: RenewalObservation["invoices"][number],
  operation: RenewalObservation,
) => {
  const { attendeeId, listingId, recurringPrice, recurringTax } =
    operation.snapshot;
  const vat = taxShare(invoice.amount, recurringTax, recurringPrice);
  const person = { id: String(attendeeId), type: "attendee" };
  const revenue = { id: String(listingId), type: "revenue" };
  const world = { id: "world", type: "external" };
  const tax = { id: "vat", type: "tax" };
  const expected = [
    ["payment", invoice.amount, world, person, invoice.cashReference],
    ["sale", invoice.amount - vat, person, revenue, invoice.saleReference],
    ["vat", vat, person, tax, invoice.vatReference],
  ] as const;
  const { after } = invoice;
  expect(after).toHaveLength(
    expected.filter(([, amount]) => amount > 0).length,
  );
  for (const [kind, amount, source, destination, reference] of expected) {
    const legs = after.filter((leg) => leg.kind === kind);
    expect(legs).toEqual(
      amount === 0
        ? []
        : [
            expect.objectContaining({
              amount,
              destination,
              eventGroup: invoice.expectedGroup,
              kind,
              occurredAt: new Date(invoice.expectedAt * 1000).toISOString(),
              reference,
              source,
            }),
          ],
    );
  }
  const balance = after.reduce(
    (total, leg) => total + (leg.kind === "payment" ? leg.amount : -leg.amount),
    0,
  );
  expect(balance).toBe(0);
};

/** Only a stale status can differ without a booking identity change. */
const expectedOutcome = ({ attempt, before, snapshot }: RenewalObservation) => {
  if (
    before.attendeeId !== snapshot.attendeeId ||
    before.id !== snapshot.id ||
    before.listingId !== snapshot.listingId ||
    before.subscriptionId !== snapshot.subscriptionId
  )
    return "booking_fence";
  if (attempt === "rollback:0") return "write_fault";
  if (attempt === "conflict:1") return "ledger_conflict";
  return "returned";
};

const reports = {
  found: "recorded",
  invalid: "refused",
  missing: "refused",
  unavailable: "unavailable",
};

const assertStoredResult = (operation: RenewalObservation) => {
  const { attempt, before, observed, readStatus, snapshot } = operation;
  const outcome = expectedOutcome(operation);
  const report = attempt === "joined:1" ? "cancelled" : reports[readStatus];
  expect(operation).toMatchObject({
    otherMoneyUnchanged: true,
    outcome,
    report: outcome === "returned" ? report : undefined,
  });
  const committed = outcome === "returned" && readStatus === "found";
  const replaced = before.subscriptionStatus !== snapshot.subscriptionStatus;
  const canWrite =
    liveStatus[before.subscriptionStatus] &&
    (!replaced || !liveStatus[observed]);
  expect(operation.after).toEqual({
    ...before,
    subscriptionStatus:
      committed && canWrite ? observed : before.subscriptionStatus,
  });
  return committed;
};

export const assertRenewals = (operations: readonly RenewalObservation[]) => {
  for (const operation of operations) {
    const committed = assertStoredResult(operation);
    expect(operation.reads).toEqual([operation.snapshot.subscriptionId]);
    for (const invoice of operation.invoices) {
      expect(invoice.attempt).toBe(operation.attempt);
      const eligible =
        invoice.amount > 0 &&
        !invoice.foreign &&
        invoice.reason !== "subscription_create";
      if (committed && eligible) assertMoney(invoice, operation);
      if (!committed || !eligible || invoice.before.length > 0)
        expect(invoice.after).toEqual(invoice.before);
    }
  }
};
