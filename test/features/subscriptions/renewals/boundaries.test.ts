// test-groups: run-alone
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { withModelDb } from "#scripts/verify-models/fixtures/db.ts";
import { requireValue } from "#shared/required-value.ts";
import type { RenewalPass } from "./cases.ts";
import { assertRenewals } from "./laws.ts";
import { observeCase } from "./observations.ts";

const paid: RenewalPass = {
  fault: false,
  invoices: [{ amount: 600, id: "paid", reason: "subscription_cycle" }],
  observed: "active",
  read: "found",
};

for (const [read, report] of [
  ["missing", "refused"],
  ["invalid", "refused"],
  ["unavailable", "unavailable"],
] as const) {
  it(`a ${read} invoice read keeps the previous payment and the live status`, async () => {
    const facts = await withModelDb(() =>
      observeCase(
        {
          name: "retained",
          passes: [paid, { ...paid, observed: "canceled", read }],
          price: 600,
          tax: 100,
        },
        0,
      ),
    );
    const invoices = facts.flatMap((operation) => operation.invoices);
    const first = requireValue(invoices[0], "Missing first payment");
    expect(first.after).toHaveLength(3);
    expect(invoices[1]).toMatchObject({
      after: first.after,
      before: first.after,
      invoice: "in_retained_paid",
    });
    expect(facts.map((op) => [op.report, op.after.subscriptionStatus])).toEqual(
      [
        ["recorded", "active"],
        [report, "active"],
      ],
    );
    expect(facts.map((op) => op.reads)).toEqual([
      ["sub_retained"],
      ["sub_retained"],
    ]);
    assertRenewals(facts);
  });
}
