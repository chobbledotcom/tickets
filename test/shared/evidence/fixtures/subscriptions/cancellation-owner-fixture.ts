/** Owner snapshots, exact refusal handling, and local provider boundaries. */
import { stub } from "@std/testing/mock";
import { execute } from "#db/client.ts";
import { sql, sqlLiteral } from "#db/sql.ts";
import {
  getSubscribedRowOrNull,
  type LiveRow,
  type SubscribedRow,
} from "#db/subscriptions.ts";
import type { ProviderRead } from "#payment/provider-read.ts";
import { type RecordCell, recordCell } from "#scripts/fp.ts";
import {
  type CancellationProbe,
  cancellationProbe,
  cancellationRequest,
  subscriptionRead,
} from "#scripts/verify-models/subscriptions/cancellation-checkout-fixture.ts";
import {
  outcomeOf,
  paidInvoice,
  providerSubscription,
  seedBooking,
} from "#scripts/verify-models/subscriptions/environment.ts";
import { requireValue } from "#shared/required-value.ts";
import type { StripeSubscription } from "#shared/stripe/schemas.ts";
import { stripeApi } from "#shared/stripe.ts";
import {
  cancelOwnerSubscription,
  type OwnerCancel,
} from "#shared/subscriptions/cancellation.ts";
import type { SubscriptionStatus } from "#shared/subscriptions/plan.ts";

export const OWNER_START = {
  amount: 600,
  id: "sub_owner",
  interval: "month",
  listingId: 1,
  status: "active",
} as const;
const LEDGER_FAULT = "model_cancel_ledger_fault";
const IDENTITY_REFUSAL =
  "NOT NULL constraint failed: listing_attendees.listing_id";

export type OwnerCase = {
  scenario: string;
  status?: SubscriptionStatus;
  cancelRefused?: boolean;
  readRefused?: boolean;
  invoiceRefused?: boolean;
  noRenewals?: boolean;
  refusal?: ProviderRead<never>;
  ledgerFault?: boolean;
  change?: "status" | "attendee" | "listing" | "subscription" | "id";
};

/** Replace one fence field while the provider read holds the original snapshot. */
const replaceOwnerSnapshot = async (
  change: OwnerCase["change"],
): Promise<number> => {
  switch (change) {
    case "status":
      await execute(
        sql`UPDATE listing_attendees SET subscription_status = 'canceled' WHERE id = 1`,
      );
      break;
    case "attendee":
      await execute(
        sql`INSERT INTO attendees (id, created) VALUES (2, '2026-03-01T00:00:00.000Z')`,
      );
      await execute(
        sql`UPDATE listing_attendees SET attendee_id = 2 WHERE id = 1`,
      );
      break;
    case "listing":
      await seedBooking({ attendeeId: 2, id: 2, listingId: 2, quantity: 0 });
      await execute(sql`DELETE FROM listing_attendees WHERE id = 2`);
      await execute(
        sql`UPDATE listing_attendees SET listing_id = 2 WHERE id = 1`,
      );
      break;
    case "subscription":
      await execute(
        sql`UPDATE listing_attendees SET subscription_id = 'sub_replaced' WHERE id = 1`,
      );
      break;
    case "id":
      await execute(sql`UPDATE listing_attendees SET id = 2 WHERE id = 1`);
      return 2;
  }
  return 1;
};

export type OwnerSnapshot = {
  row: SubscribedRow;
  before: SubscribedRow;
  storedId: number;
};

export const prepareOwnerSnapshot = async (
  sample: OwnerCase,
): Promise<OwnerSnapshot> => {
  await seedBooking({
    attendeeId: 1,
    id: 1,
    listingId: 1,
    plan: { ...OWNER_START, tax: 0 },
    quantity: 1,
  });
  const row = requireValue(
    await getSubscribedRowOrNull(1),
    "Owner fixture row missing",
  );
  const storedId = await replaceOwnerSnapshot(sample.change);
  if (sample.ledgerFault)
    await execute(sql`CREATE TRIGGER model_cancel_fault BEFORE INSERT ON transfers
    WHEN NEW.kind = 'sale' BEGIN SELECT RAISE(ABORT, ${sqlLiteral(LEDGER_FAULT)}); END`);
  const before = requireValue(
    await getSubscribedRowOrNull(storedId),
    "Owner before row missing",
  );
  return { before, row, storedId };
};

export type OwnerProbeState = CancellationProbe & {
  invoiceIdentityKept: boolean;
  invoiceReads: number;
  invoiceRequestId: string;
  observed: SubscriptionStatus | "unread";
  invoicesRead: boolean;
  finalInvoices: number;
};

export type OwnerProbe = RecordCell<OwnerProbeState>;

/** Restore every replaced boundary even when the real SQL write refuses. */
export const withOwnerProvider = async <Result>(
  sample: OwnerCase,
  run: (probe: OwnerProbe) => Promise<Result>,
): Promise<Result> => {
  const refusal =
    sample.refusal ??
    ({ reason: "rejected_request", status: "invalid" } as const);
  const probe = recordCell<OwnerProbeState>({
    ...cancellationProbe(),
    finalInvoices: 0,
    invoiceIdentityKept: true,
    invoiceReads: 0,
    invoiceRequestId: "",
    invoicesRead: false,
    observed: "unread",
  });
  const answer = (id: string): ProviderRead<StripeSubscription> => {
    const status = sample.status ?? "canceled";
    probe.patch({ observed: status });
    return {
      resource: providerSubscription({
        ...OWNER_START,
        id,
        status,
      }),
      status: "found",
    };
  };
  const subscriptionReply = (refused: boolean | undefined, id: string) =>
    Promise.resolve(refused ? refusal : answer(id));
  const readSubscription: typeof stripeApi.readSubscription = (id) => {
    probe.patch(subscriptionRead(probe.get(), id, OWNER_START.id));
    return subscriptionReply(sample.readRefused, id);
  };
  const readPaidInvoices: typeof stripeApi.readPaidInvoices = (id) => {
    const current = probe.get();
    const invoices = sample.noRenewals
      ? []
      : [paidInvoice("in_final_a"), paidInvoice("in_final_b")];
    probe.patch({
      ...(sample.invoiceRefused ? {} : { finalInvoices: invoices.length }),
      invoiceIdentityKept: current.invoiceIdentityKept && id === OWNER_START.id,
      invoiceReads: current.invoiceReads + 1,
      invoiceRequestId: id,
      invoicesRead: !sample.invoiceRefused,
    });
    return Promise.resolve(
      sample.invoiceRefused
        ? refusal
        : { resource: invoices, status: "found" as const },
    );
  };
  using _cancel = stub(stripeApi, "cancelSubscription", (id) => {
    probe.patch(cancellationRequest(probe.get(), id, OWNER_START.id));
    return subscriptionReply(sample.cancelRefused, id);
  });
  using _invoices = stub(stripeApi, "readPaidInvoices", readPaidInvoices);
  using _read = stub(stripeApi, "readSubscription", readSubscription);
  return await run(probe);
};

const expectedOwnerFailure = (error: unknown, sample: OwnerCase): boolean => {
  const message = String(error);
  if (sample.ledgerFault) return message.includes(LEDGER_FAULT);
  const replaced = sample.change !== undefined && sample.change !== "status";
  return replaced && message.includes(IDENTITY_REFUSAL);
};

export type OwnerAttemptResult = {
  answer: OwnerCancel | "threw";
  threw: boolean;
};

export const invokeOwnerCancellation = (
  row: LiveRow,
  sample: OwnerCase,
): Promise<OwnerAttemptResult> =>
  outcomeOf<OwnerAttemptResult>(
    async () => ({
      answer: await cancelOwnerSubscription(row),
      threw: false,
    }),
    [
      [
        (error) => expectedOwnerFailure(error, sample),
        { answer: "threw", threw: true },
      ],
    ],
  );
