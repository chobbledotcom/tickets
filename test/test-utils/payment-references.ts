import { assert } from "@std/assert";
import { expect } from "@std/expect";
import {
  getRefundPaymentReferences,
  getRefundPaymentReferencesForAttendee,
  type RefundPaymentReferenceOwner,
  type RefundPaymentReferenceSet,
  type RefundPaymentReferenceSource,
  type TaggedRefundPaymentReference,
} from "#db/payment-references.ts";
import { createOrLoadRefundAuthority } from "#db/provider-refund-authority.ts";
import { completeRefundAuthority } from "#db/provider-refund-authority-change.ts";
import { PAYMENT_PROVIDERS } from "#payment/providers.ts";
import { readyRefund } from "#payment/refund-authority.ts";
import { refundReplayUntil } from "#payment/refund-replay-window.ts";
import { refundRequestIdentityIndex } from "#payment/refund-request-identity.ts";
import { recordProviderRefunds } from "#shared/provider-refunds/index.ts";
import { withTestSession } from "./session.ts";

const RETURNED_AT = 1_700_000_000_000;

/** Build completed authority state through the production transition writers. */
export const markProviderRefundsReturned = async (
  references: readonly TaggedRefundPaymentReference[],
  local: "due" | "recorded" = "recorded",
): Promise<void> => {
  for (const reference of references) {
    const capability = PAYMENT_PROVIDERS[reference.provider].refundCapability;
    const identityIndex = await refundRequestIdentityIndex(reference, 1);
    const request =
      capability === "keyless"
        ? { capability, generation: 1, identityIndex }
        : {
            capability,
            generation: 1,
            identityIndex,
            replayUntil: refundReplayUntil(reference.provider, RETURNED_AT),
          };
    const row = await createOrLoadRefundAuthority({
      captured: { amount: 500, currency: "GBP" },
      now: RETURNED_AT,
      reference,
      state: readyRefund({
        evidenceRevision: 1,
        nextActionAt: RETURNED_AT,
        now: RETURNED_AT,
        request,
      }),
    });
    const completed = await completeRefundAuthority(
      row,
      row.captured,
      RETURNED_AT,
      "provider",
    );
    assert(
      completed !== null,
      "Test refund authority completion lost its revision",
    );
    if (local === "recorded") {
      await recordProviderRefunds([completed], RETURNED_AT + 1);
    }
  }
};

export const requireCompleteRefundReferences = (
  set: RefundPaymentReferenceSet,
  context = "Test payment history",
): TaggedRefundPaymentReference[] => {
  const problem = {
    complete: "is complete",
    legacy_unindexed: "is unexpectedly unindexed",
    provider_unknown: "has no recorded payment provider",
    too_many_references: "has unexpectedly many payment references",
  } satisfies Record<RefundPaymentReferenceSet["kind"], string>;
  assert(set.kind === "complete", `${context} ${problem[set.kind]}`);
  return set.references;
};

export const getCompleteRefundPaymentReferences = async (
  attendees: readonly RefundPaymentReferenceSource[],
): Promise<Map<number, TaggedRefundPaymentReference[]>> =>
  new Map(
    [
      ...(await withTestSession(() =>
        getRefundPaymentReferences(
          attendees.map(({ id, payment_id }) => ({
            currentPaymentId: payment_id,
            id,
          })),
        ),
      )),
    ].map(([attendeeId, set]) => [
      attendeeId,
      requireCompleteRefundReferences(set, `Attendee ${attendeeId}`),
    ]),
  );

export const getCompleteRefundPaymentReferencesForAttendee = async (
  attendee: RefundPaymentReferenceSource | RefundPaymentReferenceOwner,
): Promise<TaggedRefundPaymentReference[]> =>
  requireCompleteRefundReferences(
    await withTestSession(() =>
      getRefundPaymentReferencesForAttendee(
        "currentPaymentId" in attendee
          ? attendee
          : {
              currentPaymentId: attendee.payment_id,
              id: attendee.id,
            },
      ),
    ),
    `Attendee ${attendee.id}`,
  );

export const expectRefundReferences = async (
  attendeeId: number,
  expectedReferences: string[],
) => {
  const references = await getCompleteRefundPaymentReferences([
    { id: attendeeId, payment_id: "" },
  ]);
  expect(
    references.get(attendeeId)!.map((reference) => reference.reference),
  ).toEqual(expectedReferences);
};
