// test-groups: run-alone
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { execute } from "#db/client.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import {
  MODEL_TIME,
  withSubscriptionDb,
} from "#scripts/verify-models/subscriptions/environment.ts";
import { RENEWAL_CASES } from "#scripts/verify-models/subscriptions/renewal-cases.ts";
import { observeCase } from "#scripts/verify-models/subscriptions/renewal-observations.ts";
import { requireValue } from "#shared/required-value.ts";
import { assertRenewals } from "./renewal-laws.ts";

/** The last leg triggers the fault before the first read of the new payment. */
const corruptInvoice = (fault: SqlStatement) =>
  withSubscriptionDb(async () => {
    await execute(sql`CREATE TRIGGER change_renewal AFTER INSERT ON transfers
      WHEN NEW.kind = 'vat' BEGIN ${fault}; END`);
    const sample = requireValue(
      RENEWAL_CASES.find((item) => item.name === "normal"),
      "Missing ordinary renewal",
    );
    return observeCase({ ...sample, passes: sample.passes.slice(0, 1) }, 0);
  });

for (const [name, change, kind, expected] of [
  [
    "cash amount",
    sql`UPDATE transfers SET amount = 601 WHERE kind = 'payment'`,
    "payment",
    { amount: 601 },
  ],
  [
    "attendee",
    sql`UPDATE transfers SET dest_id = '999999' WHERE kind = 'payment'`,
    "payment",
    { destination: { id: "999999", type: "attendee" } },
  ],
  [
    "listing",
    sql`UPDATE transfers SET dest_id = '999999' WHERE kind = 'sale'`,
    "sale",
    { destination: { id: "999999", type: "revenue" } },
  ],
  [
    "payment time",
    sql`UPDATE transfers SET occurred_at = occurred_at + 1000 WHERE kind = 'payment'`,
    "payment",
    { occurredAt: new Date(Date.parse(MODEL_TIME) + 1000).toISOString() },
  ],
] as const) {
  it(`detects the wrong renewal ${name} in the stored invoice`, async () => {
    const facts = await corruptInvoice(change);
    const invoice = requireValue(facts.invoices[0], "Missing renewal invoice");
    expect(invoice.after.filter((leg) => leg.kind === kind)).toEqual([
      expect.objectContaining(expected),
    ]);
    expect(() => assertRenewals(facts)).toThrow();
  });
}

it("detects duplicate cash legs even when the invoice still balances", async () => {
  const facts = await corruptInvoice(sql`
    UPDATE transfers SET amount = 300 WHERE kind = 'payment';
    INSERT INTO transfers (source_type, source_id, dest_type, dest_id, amount,
      occurred_at, recorded_at, reference, event_group, kind, memo, reverses_group, posted_by)
    SELECT source_type, source_id, dest_type, dest_id, amount, occurred_at, recorded_at,
      reference || '_second', event_group, kind, memo, reverses_group, posted_by
    FROM transfers WHERE kind = 'payment'`);
  const invoice = requireValue(facts.invoices[0], "Missing split invoice");
  expect(
    invoice.after
      .filter((leg) => leg.kind === "payment")
      .map((leg) => leg.amount),
  ).toEqual([300, 300]);
  expect(() => assertRenewals(facts)).toThrow();
});
