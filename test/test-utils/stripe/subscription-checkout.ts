import { stub } from "@std/testing/mock";
import { stripeApi } from "#shared/stripe/index.ts";
import type {
  StripeCheckoutSession,
  StripeInvoicePayments,
  StripePaidInvoice,
  StripeSubscription,
} from "#shared/stripe/schemas.ts";
import { withMocks } from "#test-utils/mocks.ts";
import {
  stripeCheckoutSession,
  stripeFirstInvoice,
  stripeSubscription,
} from "#test-utils/stripe/payloads.ts";

/** What Stripe says about a finished subscription checkout: the session the
 * buyer paid, and the subscription it started. */
export type StartedSubscription = {
  invoice?: StripeInvoicePayments;
  session: Partial<StripeCheckoutSession>;
  subscription: Partial<StripeSubscription> & { id: string };
};

/** Run `body` while Stripe answers that `started` was paid and started. The
 * session is in subscription mode, so its charge comes from its first
 * invoice, `in_first`, paid by `pi_first`. */
export const withSubscriptionStarted = (
  started: StartedSubscription,
  body: () => Promise<void>,
): Promise<void> =>
  withMocks(
    () => ({
      invoice: stub(stripeApi, "readInvoicePayments", () =>
        Promise.resolve({
          resource: started.invoice ?? stripeFirstInvoice(),
          status: "found" as const,
        }),
      ),
      read: stub(stripeApi, "readSubscription", () =>
        Promise.resolve({
          resource: stripeSubscription(started.subscription),
          status: "found" as const,
        }),
      ),
      retrieve: stub(stripeApi, "retrieveCheckoutSession", () =>
        Promise.resolve(
          stripeCheckoutSession({
            invoice: "in_first",
            mode: "subscription",
            payment_intent: null,
            subscription: started.subscription.id,
            ...started.session,
          }),
        ),
      ),
    }),
    body,
  );

/** Stub every subscription read to report `status`. The caller restores the
 * stub. */
export const stubSubscriptionRead = (status: StripeSubscription["status"]) =>
  stub(stripeApi, "readSubscription", (id: string) =>
    Promise.resolve({
      resource: stripeSubscription({ id, status }),
      status: "found" as const,
    }),
  );

/** Stub the observed status and paid invoices. The caller restores the stubs. */
export const stubStripeRenewals = (
  status: StripeSubscription["status"],
  invoices: readonly StripePaidInvoice[],
) => ({
  invoices: stub(stripeApi, "readPaidInvoices", () =>
    Promise.resolve({ resource: invoices, status: "found" as const }),
  ),
  read: stubSubscriptionRead(status),
});

export const withStripeRenewals = (
  status: StripeSubscription["status"],
  invoices: readonly StripePaidInvoice[],
  body: () => Promise<void>,
): Promise<void> => withMocks(() => stubStripeRenewals(status, invoices), body);
