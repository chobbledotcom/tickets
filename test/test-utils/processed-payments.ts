import { assert } from "@std/assert";
import { expect } from "@std/expect";
import type { OwnerKeyEncrypted } from "#crypto/sealed.ts";
import { executeBatch, queryOne } from "#db/client.ts";
import { batchFinalizeStatements } from "#db/payment-finalize.ts";
import {
  matchingPaymentReferenceIndexes,
  paymentReferenceIndex,
} from "#db/payment-reference-store.ts";
import {
  getRefundPaymentReferences,
  type RefundPaymentReference,
  type TaggedRefundPaymentReference,
} from "#db/payment-references.ts";
import {
  type ProcessedPayment,
  releaseReservation,
  reserveSession,
} from "#db/processed-payments.ts";
import { sql } from "#db/sql.ts";
import { requiredMapValue } from "#fp";
import type {
  PaymentReference,
  TaggedPaymentReference,
} from "#payment/provider-reference.ts";
import {
  bookAttendee,
  bookedAttendee,
} from "#test-utils/db-helpers/attendee-payments.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { requireCompleteRefundReferences } from "#test-utils/payment-references.ts";
import { refundReference } from "#test-utils/payment-state.ts";
import type { PaymentProviderType } from "#types";

type StoredProcessedPayment = ProcessedPayment & {
  paymentSessionId: string;
  processedAt: string;
  paymentReference: OwnerKeyEncrypted | "";
};

export const getProcessedPayment = (
  sessionId: string,
): Promise<StoredProcessedPayment | null> =>
  queryOne<StoredProcessedPayment>(
    sql`SELECT payment_session_id AS paymentSessionId, attendee_id AS attendeeId,
            processed_at AS processedAt, ticket_tokens AS ticketTokens,
            failure_data AS failureData, payment_reference AS paymentReference
     FROM processed_payments WHERE payment_session_id = ${sessionId}`,
  );

export const expectSessionFailed = async (sessionId: string): Promise<void> => {
  const record = await getProcessedPayment(sessionId);
  if (!record) throw new Error(`Processed payment ${sessionId} was not stored`);
  expect(record.attendeeId).toBeNull();
  const failureData: unknown = record.failureData;
  assert(
    typeof failureData === "string",
    `Processed payment ${sessionId} failure data was not a string`,
  );
  expect(failureData.length).toBeGreaterThan(0);
};

/** A provider-validated reference written by a modern payment callback. */
export const taggedPaymentReference = (
  reference: string,
  provider: PaymentProviderType = "stripe",
): TaggedPaymentReference => ({ kind: "tagged", provider, reference });

/** Finalize a reserved payment through the same guarded batch as checkout. */
export const finalizeReservedPayment = async (
  sessionId: string,
  attendeeId: number,
  ticketToken = "tok-test",
  paymentReference: TaggedPaymentReference = taggedPaymentReference(
    `pi_${sessionId}`,
  ),
): Promise<void> => {
  await executeBatch(
    await batchFinalizeStatements(
      sessionId,
      attendeeId,
      paymentReference,
      ticketToken,
    ),
  );
};

/** A payment row that another delivery has reserved and not yet settled. */
export const reservedPayment = async (sessionId: string): Promise<void> => {
  await reserveSession(sessionId);
};

/** The delivery that held the payment row failed before it stored anything,
 * and gave the row back. */
export const releasedPayment = (sessionId: string): Promise<void> =>
  releaseReservation(sessionId);

/** Reserve and finalize a payment row for tests that only need completed state. */
export const finalizeProcessedPayment = async (
  ...args: Parameters<typeof finalizeReservedPayment>
): Promise<void> => {
  await reserveSession(args[0]);
  await finalizeReservedPayment(...args);
};

/** One attendee on a fresh listing, holding one finalized payment row. The
 *  starting point for every test about what a live payment lets you do. */
export const bookedWithPayment = async (
  sessionId: string,
  paymentReference: string,
): Promise<number> => {
  const listing = await createTestListing();
  const booked = await bookAttendee(listing, {
    email: "buyer@example.com",
    name: "Buyer",
  });
  const attendeeId = bookedAttendee(booked).id;
  await finalizeProcessedPayment(
    sessionId,
    attendeeId,
    "tok",
    taggedPaymentReference(paymentReference),
  );
  return attendeeId;
};

/** One attendee's references, read the way every caller reads them. */
export const refundReferencesFor = async (
  attendeeId: number,
  privateKey: CryptoKey,
): Promise<TaggedRefundPaymentReference[]> =>
  requireCompleteRefundReferences(
    requiredMapValue(
      await getRefundPaymentReferences(
        [{ currentPaymentId: "", id: attendeeId }],
        privateKey,
      ),
      attendeeId,
    ),
    `Attendee ${attendeeId}`,
  );

/** A reference as the production read hands it back — the fixture builder's
 *  shape with the real blind index rather than the builder's stand-in. */
type ReadReferenceValues = Partial<
  Omit<TaggedRefundPaymentReference, keyof TaggedPaymentReference>
>;

export function readReference(
  payment: TaggedPaymentReference,
  values?: ReadReferenceValues,
): Promise<TaggedRefundPaymentReference>;
export function readReference(
  payment: PaymentReference,
  values?: ReadReferenceValues,
): Promise<RefundPaymentReference>;
export async function readReference(
  payment: PaymentReference,
  values: ReadReferenceValues = {},
): Promise<RefundPaymentReference> {
  const index = await paymentReferenceIndex(payment);
  const facts = {
    ...refundReference(payment.reference, values),
    index,
    matchingIndexes:
      values.matchingIndexes ??
      (await matchingPaymentReferenceIndexes(payment)),
  };
  return { ...facts, ...payment };
}

/** Assert the exact decrypted provider reference attached to one attendee. */
export const expectProcessedPaymentReference = async (
  attendeeId: number,
  sessionId: string,
  paymentReference: PaymentReference,
  privateKey: CryptoKey,
): Promise<void> => {
  expect(await refundReferencesFor(attendeeId, privateKey)).toEqual([
    await readReference(paymentReference, {
      rowSessionIds: [sessionId],
      sessionIds: [sessionId],
    }),
  ]);
};
