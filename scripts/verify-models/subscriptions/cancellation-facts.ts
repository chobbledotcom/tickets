import type { OwnerCancel } from "#shared/subscriptions/cancellation.ts";
import type { SubscriptionStatus } from "#shared/subscriptions/plan.ts";

export type CancellationProbe = {
  cancels: number;
  requestId: string;
  reads: number;
  readRequestId: string;
  readIdentityKept: boolean;
  invoiceReads: number;
  invoiceRequestId: string;
  invoiceIdentityKept: boolean;
};

type Attempt = CancellationProbe & {
  after: string;
  attempt: number;
  attendeeId: number;
  bookingId: number;
  listingId: number;
  observed: string;
  planKept: boolean;
  quantity: number;
  scenario: string;
  subscriptionId: string;
  threw: boolean;
};

export type CancellationFacts = {
  checkouts: (Attempt & {
    authorityLocal: string;
    authorityReturned: number;
    authorityRows: number;
    chargeNamed: boolean;
    confirmed: boolean;
    disposition: string;
    durableRefunded: boolean;
    endOrder: number;
    entrypoint: string;
    failureStored: boolean;
    held: number;
    heldAtCancel: number;
    owned: boolean;
    paymentLegs: number;
    paymentReference: string;
    planAtCancel: number;
    planRows: number;
    refundBeforeEnd: number;
    refundCash: number;
    refunded: boolean;
    refundLegs: number;
    refundOrder: number;
    refundReference: string;
    refunds: number;
    sessionId: string;
    signedOrder: boolean;
    start: SubscriptionStatus;
  })[];
  owners: (Attempt & {
    answer: OwnerCancel | "threw";
    before: SubscriptionStatus;
    cash: number;
    finalInvoices: number;
    firstCash: number;
    firstGroup: string;
    firstInvoice: string;
    firstLegs: number;
    identityCurrent: boolean;
    invoicesRead: boolean;
    legs: number;
    secondCash: number;
    secondGroup: string;
    secondInvoice: string;
    secondLegs: number;
  })[];
  writes: {
    affected: number;
    after: SubscriptionStatus;
    before: SubscriptionStatus;
    snapshot: SubscriptionStatus;
    target: SubscriptionStatus;
  }[];
};

/** Each fault changes a database write or provider request before readback. */
export type CancellationFault =
  | "none"
  | "local-end-without-money"
  | "cancelled-answer-on-live-row"
  | "stale-overwrite"
  | "zero-renewal-identity-bypass"
  | "wrong-cancellation-identity"
  | "wrong-owner-subscription-read"
  | "wrong-owner-invoice-read"
  | "wrong-checkout-subscription-read"
  | "anchorless-plan-loss"
  | "refund-before-confirmed-end"
  | "duplicate-refund"
  | "false-local-completion";
