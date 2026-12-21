// test-groups: run-alone
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { cancellationFacts } from "#scripts/verify-models/subscriptions/cancellation.ts";
import type {
  CancellationFacts,
  CancellationFault,
} from "#scripts/verify-models/subscriptions/cancellation-facts.ts";
import { assertCancellation } from "./cancellation-fixture.ts";

/** Each fault must reach the real boundary and violate the clean assertion. */
const faults = {
  "anchorless-plan-loss": ["checkouts", 1, { held: 0, planRows: 0 }],
  "cancelled-answer-on-live-row": [
    "owners",
    0,
    { after: "active", answer: "cancelled", cash: 1200 },
  ],
  "duplicate-refund": [
    "checkouts",
    2,
    { durableRefunded: true, refundCash: 1200, refundLegs: 2, refunds: 1 },
  ],
  "false-local-completion": [
    "checkouts",
    2,
    { authorityLocal: "recorded", durableRefunded: true, refundLegs: 0 },
  ],
  "local-end-without-money": [
    "owners",
    0,
    { after: "canceled", before: "active", cash: 0, legs: 0, threw: true },
  ],
  "refund-before-confirmed-end": [
    "checkouts",
    0,
    {
      authorityReturned: 600,
      confirmed: false,
      refundBeforeEnd: 1,
      refunds: 1,
    },
  ],
  "stale-overwrite": [
    "writes",
    0,
    { affected: 0, after: "active", before: "canceled" },
  ],
  "wrong-cancellation-identity": [
    "owners",
    0,
    { cancels: 1, requestId: "sub_wrong", subscriptionId: "sub_owner" },
  ],
  "wrong-checkout-subscription-read": [
    "checkouts",
    0,
    { readIdentityKept: false, readRequestId: "sub_wrong", reads: 1 },
  ],
  "wrong-owner-invoice-read": [
    "owners",
    0,
    {
      invoiceIdentityKept: false,
      invoiceReads: 1,
      invoiceRequestId: "sub_wrong",
    },
  ],
  "wrong-owner-subscription-read": [
    "owners",
    0,
    { readIdentityKept: false, readRequestId: "sub_wrong", reads: 1 },
  ],
  "zero-renewal-identity-bypass": [
    "owners",
    0,
    {
      after: "canceled",
      answer: "cancelled",
      finalInvoices: 0,
      identityCurrent: false,
    },
  ],
} as const satisfies Record<
  Exclude<CancellationFault, "none">,
  readonly [keyof CancellationFacts, number, object]
>;

for (const fault of Object.keys(faults) as (keyof typeof faults)[]) {
  it(`detects ${fault} through the provider or stored rows`, async () => {
    const facts = await cancellationFacts(fault);
    const [table, index, expected] = faults[fault];
    expect(facts[table][index]).toMatchObject(expected);
    expect(() => assertCancellation(facts)).toThrow();
  });
}
