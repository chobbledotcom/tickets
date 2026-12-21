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
/* jscpd:ignore-start -- static data, not code */
const faults = {
  "anchorless-plan-loss": [
    "checkouts",
    1,
    {
      after: "absent",
      attempt: 2,
      attendeeId: -1,
      bookingId: -1,
      held: 0,
      heldAtCancel: 1,
      listingId: -1,
      owned: true,
      planAtCancel: 1,
      planKept: false,
      planRows: 0,
      quantity: -1,
      refunds: 0,
      scenario: "anchorless",
      signedOrder: true,
    },
  ],
  "cancelled-answer-on-live-row": [
    "owners",
    0,
    {
      after: "active",
      answer: "cancelled",
      cash: 1200,
      invoicesRead: true,
      scenario: "owner-final",
      threw: false,
    },
  ],
  "duplicate-refund": [
    "checkouts",
    2,
    {
      attempt: 3,
      durableRefunded: true,
      paymentLegs: 1,
      refundCash: 1200,
      refundLegs: 2,
      refunds: 1,
      scenario: "retry",
    },
  ],
  "false-local-completion": [
    "checkouts",
    2,
    {
      attempt: 3,
      authorityLocal: "recorded",
      durableRefunded: true,
      held: 0,
      refundCash: 0,
      refundLegs: 0,
      refunds: 1,
      scenario: "retry",
    },
  ],
  "local-end-without-money": [
    "owners",
    0,
    {
      after: "canceled",
      answer: "threw",
      before: "active",
      cash: 0,
      legs: 0,
      scenario: "owner-ledger-fault",
      threw: true,
    },
  ],
  "refund-before-confirmed-end": [
    "checkouts",
    0,
    {
      attempt: 1,
      authorityReturned: 600,
      confirmed: false,
      endOrder: 0,
      refundBeforeEnd: 1,
      refundOrder: 2,
      refunds: 1,
      scenario: "retry",
      threw: true,
    },
  ],
  "stale-overwrite": [
    "writes",
    0,
    {
      affected: 0,
      after: "active",
      before: "canceled",
      snapshot: "active",
      target: "active",
    },
  ],
  "wrong-cancellation-identity": [
    "owners",
    0,
    {
      after: "active",
      cancels: 1,
      cash: 0,
      requestId: "sub_wrong",
      scenario: "owner-final",
      subscriptionId: "sub_owner",
      threw: true,
    },
  ],
  "wrong-checkout-subscription-read": [
    "checkouts",
    0,
    {
      invoiceReads: 0,
      readIdentityKept: false,
      readRequestId: "sub_wrong",
      reads: 1,
      requestId: "sub_failed",
      scenario: "read-ended",
      subscriptionId: "sub_failed",
    },
  ],
  "wrong-owner-invoice-read": [
    "owners",
    0,
    {
      invoiceIdentityKept: false,
      invoiceReads: 1,
      invoiceRequestId: "sub_wrong",
      readRequestId: "",
      reads: 0,
      requestId: "sub_owner",
      scenario: "owner-final",
      subscriptionId: "sub_owner",
    },
  ],
  "wrong-owner-subscription-read": [
    "owners",
    0,
    {
      invoiceIdentityKept: true,
      invoiceReads: 1,
      invoiceRequestId: "sub_owner",
      readIdentityKept: false,
      readRequestId: "sub_wrong",
      reads: 1,
      requestId: "sub_owner",
      scenario: "owner-read-ended",
      subscriptionId: "sub_owner",
    },
  ],
  "zero-renewal-identity-bypass": [
    "owners",
    0,
    {
      after: "canceled",
      answer: "cancelled",
      before: "active",
      cash: 0,
      finalInvoices: 0,
      identityCurrent: false,
      invoicesRead: true,
      legs: 0,
      scenario: "owner-no-renewals-replaced-subscription",
      threw: false,
    },
  ],
} as const satisfies Record<
  Exclude<CancellationFault, "none">,
  readonly [keyof CancellationFacts, number, object]
>;
/* jscpd:ignore-end */

for (const fault of Object.keys(faults) as (keyof typeof faults)[]) {
  it(`detects ${fault} through the provider or stored rows`, async () => {
    const facts = await cancellationFacts(fault);
    const [table, index, expected] = faults[fault];
    expect(facts[table][index]).toMatchObject(expected);
    expect(() => assertCancellation(facts)).toThrow();
  });
}
