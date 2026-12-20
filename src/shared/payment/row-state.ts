// effects: pure
/**
 * Everything one payment row remembers besides its own resolution. The
 * `failure_data` slot holds ONE record with a field per concern. The fields
 * are the claim a run holds, the marker saying the owner must look, and the
 * terminal outcome a later delivery replays. A writer can change its own
 * field and leave the others exactly as it found them.
 *
 * This module is pure: it says what the record means and how it reads and
 * writes. Who can change it is the claim's job.
 */

import * as v from "valibot";
import { RefundCodeSchema } from "#payment/placeholder-refund.ts";
import { PaymentReviewCaseSchema } from "#payment/review.ts";
import { definedProperties } from "#shared/forms/field.ts";
import { integerAtLeast } from "#shared/validation/number.ts";
import { defineStoredJson } from "#shared/validation/stored-json.ts";

const SortedAttendeeIdsSchema = v.pipe(
  v.array(integerAtLeast(1)),
  v.nonEmpty(),
  v.check(
    (ids) =>
      ids.every((id, index) => {
        const previous = ids[index - 1];
        return previous === undefined || previous < id;
      }),
    "Refund claim attendee ids must be sorted and unique",
  ),
);

const refundClaimFields = {
  attendeeIds: SortedAttendeeIdsSchema,
  commandId: v.string(),
  /**
   * @unread-fields persisted-format: readRowState validates persisted
   * processed_payments.failure_data JSON strictly through RefundClaimSchema.
   */
  scope: v.literal("attendee_set"),
  writtenAt: v.string(),
};

/**
 * One refund command's hold on this row. The attendee ids name the people who
 * initiated this exact reference group. It is only an edit and ledger fence.
 * payment_charges owns every provider-send state.
 */
export const RefundClaimSchema = v.strictObject({
  ...refundClaimFields,
  phase: v.literal("checking"),
});
export type RefundClaim = v.InferOutput<typeof RefundClaimSchema>;
export type RefundClaimPhase = RefundClaim["phase"];

/** The handled payment failure a later redirect or webhook retry replays:
 *  message, status, and whether a refund was already issued. The replay does
 *  not re-validate the listing and does not re-attempt the refund. `error` can
 *  embed an encrypted-at-rest listing name, so the whole record is stored
 *  encrypted. Keep it free of anything that must not round-trip through that
 *  key. */
export const StoredPaymentFailureSchema = v.strictObject({
  /** Set when a stored placeholder still owes follow-up money records, so a
   * replayed delivery knows to check them — never part of the answer. The
   * code lets a resume rebuild the exact refund reason for the note and the
   * ledger label. The resume does not guess it back out of the message text. */
  completion: v.optional(v.strictObject({ code: RefundCodeSchema })),
  error: v.string(),
  refunded: v.optional(v.boolean()),
  status: v.optional(v.pipe(v.number(), v.safeInteger())),
});
export type StoredPaymentFailure = v.InferOutput<
  typeof StoredPaymentFailureSchema
>;

/** The answer a replayed session gives its caller: the stored failure
 * without the completion marker, which is bookkeeping, not a message. */
export const sessionAnswerOf = (
  failure: StoredPaymentFailure,
): Omit<StoredPaymentFailure, "completion"> => ({
  error: failure.error,
  ...definedProperties({
    refunded: failure.refunded,
    status: failure.status,
  }),
});

/**
 * Money the provider sent back that our books do not have.
 *
 * Its own field because none of the others means it. A claim says someone
 * works on this. An outcome says it ended. A review marker says the records
 * disagree. "The money moved and nobody wrote it down" is a fourth thing.
 * It is the one an operator has to act on, so the row that proves it has to
 * survive until they do.
 */
export const UnrecordedRefundSchema = v.strictObject({
  returnedAt: v.string(),
});
/** The whole record. Every field is optional: a row carries only the
 *  concerns it reached. A claim without an outcome while a run works, an
 *  outcome without a claim once one finishes. */
const paymentRowStateFields = {
  claim: v.optional(RefundClaimSchema),
  outcome: v.optional(StoredPaymentFailureSchema),
  unrecorded: v.optional(UnrecordedRefundSchema),
};

const paymentRowStateSchemaWith = <
  TReview extends v.BaseSchema<unknown, unknown, v.BaseIssue<unknown>>,
>(
  review: TReview,
) =>
  v.strictObject({
    ...paymentRowStateFields,
    review: v.optional(review),
  });

const PaymentRowStateSchema = paymentRowStateSchemaWith(
  PaymentReviewCaseSchema,
);
export type PaymentRowState = v.InferOutput<typeof PaymentRowStateSchema>;

/** A row carrying nothing yet. */
export const EMPTY_ROW_STATE: PaymentRowState = {};

const rowStateJson = defineStoredJson(PaymentRowStateSchema);

/** Read the one canonical record out of a decrypted slot. */
export const readRowState = rowStateJson.read;

/** Write the record back out. */
export const writeRowState = rowStateJson.write;

/** Whether this record holds nothing at all, and so must be stored as the
 *  empty slot rather than as an empty JSON object. */
export const isEmptyRowState = (state: PaymentRowState): boolean =>
  state.claim === undefined &&
  state.outcome === undefined &&
  state.review === undefined &&
  state.unrecorded === undefined;
