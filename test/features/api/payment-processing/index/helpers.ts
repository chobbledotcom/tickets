import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { execute } from "#db/client.ts";
import { getListingWithCount } from "#db/listings/records.ts";
import { sql } from "#db/sql.ts";
import type { CreatedEntry } from "#features/api/payment-processing/create.ts";
import { processPaymentSession } from "#features/api/payment-processing/index.ts";
import type {
  PaymentResult,
  ValidatedSession,
} from "#features/api/webhook-types.ts";
import type { BookingIntent } from "#shared/booking-intent.ts";
import type { ValidatedPaymentSession } from "#shared/payments.ts";
import {
  createTestAttendee,
  getAttendeesRaw,
  readPendingNotificationFlags,
} from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { webhookMeta } from "#test-utils/factories.ts";
import { expectSessionFailed } from "#test-utils/processed-payments.ts";
import type { PaymentProviderType } from "#types";

export const bookingIntent = (
  items: BookingIntent["items"],
  overrides: Partial<Omit<BookingIntent, "items">> = {},
): BookingIntent => ({
  address: "",
  date: null,
  email: "buyer@example.com",
  items,
  modifiers: [],
  name: "Buyer",
  phone: "",
  special_instructions: "",
  ...overrides,
});

/** Build `count` booking items (at least one) and wrap them in a non-empty
 * tuple for {@link bookingIntent}. */
export const buildBookingItems = async (
  count: number,
  make: (index: number) => Promise<BookingIntent["items"][number]>,
): Promise<BookingIntent["items"]> => {
  const items = await Array.from({ length: count }, (_, index) => index).reduce<
    Promise<BookingIntent["items"][number][]>
  >(
    async (acc, index) => [...(await acc), await make(index)],
    Promise.resolve([]),
  );
  const [first, ...rest] = items;
  return [first!, ...rest];
};

export const paymentSession = (
  id: string,
  amountTotal: number,
  intent: BookingIntent,
  provider: PaymentProviderType = "stripe",
): ValidatedPaymentSession => ({
  amountTotal,
  createdAt: "2026-07-01T12:00:00.000Z",
  currency: "GBP",
  id,
  metadata: webhookMeta({
    email: intent.email,
    items: JSON.stringify(intent.items),
    name: intent.name,
  }),
  paymentReference: `pi_${id}`,
  paymentStatus: "paid",
  provider,
});

export const trustedPayment = (
  id: string,
  intent: BookingIntent,
  amountTotal: number,
  provider: PaymentProviderType = "stripe",
): ValidatedSession => ({
  intent,
  receipt: false,
  session: paymentSession(id, amountTotal, intent, provider),
  verdict: { agreed: amountTotal, verdict: "trusted" },
});

export const singleListingPayment = async (
  id: string,
  unitPrice: number,
  paidPrice = unitPrice,
): Promise<{
  data: ValidatedSession;
  listing: Awaited<ReturnType<typeof createTestListing>>;
}> => {
  const listing = await createTestListing({ maxAttendees: 5, unitPrice });
  return {
    data: trustedPayment(
      id,
      bookingIntent([{ e: listing.id, p: paidPrice, q: 1 }]),
      paidPrice,
    ),
    listing,
  };
};

/** The same payment against a listing whose registration webhook is set, so
 * the booking owes a webhook send beside its confirmation email. */
export const singleListingPaymentWithWebhook = async (
  id: string,
  unitPrice: number,
): Promise<{
  data: ValidatedSession;
  listing: Awaited<ReturnType<typeof createTestListing>>;
}> => {
  const listing = await createTestListing({
    maxAttendees: 5,
    unitPrice,
    webhookUrl: "https://hooks.example.com/registration",
  });
  return {
    data: trustedPayment(
      id,
      bookingIntent([{ e: listing.id, p: unitPrice, q: 1 }]),
      unitPrice,
    ),
    listing,
  };
};

export const ledgeredPaymentWithoutReservation = async (
  id: string,
  unitPrice: number,
): Promise<
  Awaited<ReturnType<typeof singleListingPayment>> & {
    attendeeId: number;
  }
> => {
  const payment = await singleListingPayment(id, unitPrice);
  const first = await processPaymentSession(id, payment.data);
  assert(first.success, "Expected first payment to succeed");
  const attendees = await getAttendeesRaw(payment.listing.id);
  assert(
    attendees[0] !== undefined,
    "Expected first payment to create an attendee",
  );
  await execute(
    sql`DELETE FROM processed_payments WHERE payment_session_id = ${id}`,
  );
  return { ...payment, attendeeId: attendees[0].id };
};

export const expectStoredRefund = async (
  result: PaymentResult,
  expected: { detail: string; listingId: number; sessionId: string },
  refund: { calls: unknown[] },
): Promise<void> => {
  expect(result.success).toBe(false);
  assert(!result.success, "Expected a stored refund");
  expect(result.detail).toBe(expected.detail);
  expect(result.refunded).toBe(true);
  expect((await getAttendeesRaw(expected.listingId))[0]?.quantity).toBe(0);
  expect(refund.calls).toHaveLength(1);
  await expectSessionFailed(expected.sessionId);
};

/** One booked line, as the code that writes the booking hands it on. */
export const bookedLine = async (
  name: string,
): Promise<{ attendeeId: number; entry: CreatedEntry; listingId: number }> => {
  const listing = await createTestListing({
    maxAttendees: 50,
    name,
    unitPrice: 1000,
  });
  const attendee = await createTestAttendee(
    listing.id,
    listing.slug,
    "Booked",
    `${listing.slug}@example.com`,
  );
  const loaded = await getListingWithCount(listing.id);
  return {
    attendeeId: attendee.id,
    entry: { attendee, listing: loaded! } as CreatedEntry,
    listingId: listing.id,
  };
};

/** Reads the booking's one attendee's pending notification flags back. */
export const readBookingFlags = async (listingId: number) => {
  const attendee = (await getAttendeesRaw(listingId))[0]!;
  return readPendingNotificationFlags(attendee.id);
};
