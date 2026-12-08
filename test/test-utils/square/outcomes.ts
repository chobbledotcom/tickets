import { assertThrows } from "@std/assert";
import { stub } from "@std/testing/mock";
import * as v from "valibot";
import type { ProviderRead } from "#payment/provider-read.ts";
import type { WebhookEvent } from "#shared/payments.ts";
import type { SquareOrder, SquarePayment } from "#shared/square/wire.ts";
import { squarePaymentProvider } from "#shared/square-provider.ts";

/** Deliver one completed Square payment webhook to the provider adapter. */
export const completedSquareWebhook = (
  paymentId: string,
  orderId: string,
): ReturnType<typeof squarePaymentProvider.resolveWebhookSession> =>
  squarePaymentProvider.resolveWebhookSession({
    data: {
      object: {
        payment: { id: paymentId, order_id: orderId, status: "COMPLETED" },
      },
    },
    id: `evt_${paymentId}`,
    type: "payment.updated",
  });

const optionalProviderRead = <T>(resource: T | null): ProviderRead<T> =>
  resource ? { resource, status: "found" } : { status: "missing" };

/** Wrap an optional Square order in the provider read it represents. */
export const squareOrderRead = (
  order: SquareOrder | null,
): ProviderRead<SquareOrder> => optionalProviderRead(order);

/** Wrap an optional Square payment in the provider read it represents. */
export const squarePaymentRead = (
  payment: SquarePayment | null,
): ProviderRead<SquarePayment> => optionalProviderRead(payment);

/** Produce the boundary error Square adapters receive from malformed data. */
export const squareBoundaryValidationError = (): unknown =>
  assertThrows(() => v.parse(v.string(), 1), v.ValiError);

/** Accept every Square webhook signature, and read `event` as the body. */
export const stubSquareWebhookVerify = (event: WebhookEvent) =>
  stub(squarePaymentProvider, "verifyWebhookSignature", () =>
    Promise.resolve({ listing: event, valid: true as const }),
  );
