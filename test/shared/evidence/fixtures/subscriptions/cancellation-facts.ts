import type { CancellationProbe } from "#scripts/verify-models/subscriptions/cancellation-checkout-fixture.ts";
import type { OwnerCancel } from "#shared/subscriptions/cancellation.ts";
import type { SubscriptionStatus } from "#shared/subscriptions/plan.ts";

type Attempt = CancellationProbe & {
  attempt: number;
  attendeeId: number;
  bookingId: number;
  invoiceReads: number;
  listingId: number;
  planKept: boolean;
  quantity: number;
  scenario: string;
  subscriptionId: string;
  threw: boolean;
};

export type CancellationTransfer = {
  amount: number;
  eventGroup: string;
  kind: string;
};

export type CancellationFacts = {
  checkouts: (Attempt & {
    after: string;
    authorityLocal: string;
    authorityReturned: number;
    authorityRows: number;
    chargeNamed: boolean;
    confirmed: boolean;
    durableRefunded: boolean;
    endOrder: number;
    entrypoint: string;
    failureStored: boolean;
    held: number;
    heldAtCancel: number;
    observed: SubscriptionStatus;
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
    start: SubscriptionStatus;
  })[];
  owners: (Attempt & {
    after: SubscriptionStatus;
    answer: OwnerCancel | "threw";
    before: SubscriptionStatus;
    finalInvoices: number;
    identityCurrent: boolean;
    invoiceRequestId: string;
    invoiceIdentityKept: boolean;
    invoicesRead: boolean;
    observed: SubscriptionStatus | "unread";
    transfers: CancellationTransfer[];
  })[];
  writes: {
    affected: number;
    after: SubscriptionStatus;
    before: SubscriptionStatus;
    snapshot: SubscriptionStatus;
    target: SubscriptionStatus;
  }[];
};
