/** Single-attendee refund routes. */

import { logActivity } from "#db/activity-log.ts";
import { combinePageParts, readPart } from "#db/fill-together.ts";
import { paymentWorkPart } from "#db/payment-admit-move.ts";
import type { PaymentReferenceRow } from "#db/payment-reference-rows.ts";
import {
  customerPaymentRowsPart,
  openCustomerReferences,
  type TaggedRefundPaymentReference,
} from "#db/payment-references.ts";
import {
  type AttendeeWithBooking,
  attendeeActions,
} from "#features/admin/attendees-route-helpers.ts";
import { refundWorkRemains } from "#features/admin/refunds/candidates.ts";
import { processRefundBatch } from "#features/admin/refunds/provider.ts";
import { refundReferenceProblemMessage } from "#features/admin/refunds/readiness-problem.ts";
import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import { adminRedirect } from "#features/response.ts";
import { identity } from "#fp";
import { t } from "#i18n";
import type { PaymentWork, PaymentWorkStatus } from "#payment/admit-move.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import {
  adminBlockedRefundAttendeePage,
  adminRefundAttendeePage,
} from "#templates/admin/attendees.tsx";
import type { Attendee } from "#types";
import { refundError, singleRefundResultError } from "./single-result.ts";

type RefundableCharges =
  | { kind: "nothing"; reason: string }
  | { kind: "unsafe"; reason: string }
  | { kind: "refundable"; references: TaggedRefundPaymentReference[] };

type RefundChecks = { payments: PaymentReferenceRow[]; work: PaymentWork };

const refundChecks = (id: number) =>
  combinePageParts(
    { payments: customerPaymentRowsPart(id), work: paymentWorkPart(id) },
    identity<RefundChecks>,
  );

/** What remains, shared by the page guard and submitted action. */
const whatIsLeftToRefund = async (
  attendee: Attendee,
  { payments, work }: RefundChecks,
): Promise<RefundableCharges> => {
  const workReason = {
    clear: null,
    moving: t("error.refund_pending"),
    needs_money_record: t("error.refund_not_recorded"),
    needs_provider_recovery: t("error.refund_recovery_required"),
    needs_review: t("error.payment_needs_review"),
  } satisfies Record<PaymentWorkStatus, string | null>;
  const reason = workReason[work.status];
  if (reason !== null) return { kind: "unsafe", reason };
  const referenceSet = await openCustomerReferences(
    attendee,
    payments,
    await requireRequestPrivateKey(),
  );
  if (referenceSet.kind !== "complete") {
    return {
      kind: "unsafe",
      reason: refundReferenceProblemMessage(referenceSet),
    };
  }
  const references = referenceSet.references;
  // A part refund still leaves money to send back, while a leftover hold still
  // needs a run to remove it. Use the same rule as the bulk candidate list.
  if (!refundWorkRemains(attendee, references)) {
    return { kind: "nothing", reason: t("error.already_refunded") };
  }
  return references.length === 0
    ? { kind: "nothing", reason: t("error.no_payment_to_refund") }
    : { kind: "refundable", references };
};

interface RefundPageState {
  reason: string | null;
  render: typeof adminRefundAttendeePage;
}

const getRefundPageState = async (
  data: AttendeeWithBooking,
  checks: RefundChecks,
): Promise<RefundPageState> => {
  if (!data.activeBooking) {
    return {
      reason: t("error.no_payment_to_refund"),
      render: adminRefundAttendeePage,
    };
  }
  const left = await whatIsLeftToRefund(data.attendee, checks);
  return {
    reason: left.kind === "refundable" ? null : left.reason,
    render:
      left.kind === "unsafe"
        ? adminBlockedRefundAttendeePage
        : adminRefundAttendeePage,
  };
};

const handleAdminAttendeeRefundGet = attendeeActions.refund.page(
  "/admin/attendees/:attendeeId/refund",
  refundChecks,
  getRefundPageState,
);

const handleAttendeeRefund = attendeeActions.refund.verified(
  "/admin/attendees/:attendeeId/refund",
  "refund",
  async (data, form) => {
    const attendeeId = data.attendee.id;
    const listingId = data.listingId;
    const returnUrl = form.getString("returnUrl");
    // An attendee needs this exact live booking line before its payment can be
    // refunded from this listing.
    if (!data.activeBooking) {
      return refundError(
        attendeeId,
        t("error.no_payment_to_refund"),
        returnUrl,
      );
    }
    const left = await whatIsLeftToRefund(
      data.attendee,
      await readPart(refundChecks(attendeeId)),
    );
    if (left.kind === "unsafe") {
      return refundError(attendeeId, left.reason, returnUrl, "actions");
    }
    if (left.kind === "nothing") {
      return refundError(attendeeId, left.reason, returnUrl);
    }

    // A run of one follows the same claim and ledger path as a bulk wave.
    const result = await processRefundBatch(
      [{ attendee: data.attendee, references: left.references }],
      listingId,
      { audience: "single" },
    );
    const resultError = await singleRefundResultError(
      result,
      attendeeId,
      returnUrl,
    );
    if (resultError) return resultError;
    await logActivity("Refund issued", listingId, attendeeId);
    return adminRedirect(
      "attendeeActions",
      { attendeeId },
      t("success.refund_issued"),
      true,
      { form },
    );
  },
);

/** Routes that refund one attendee. */
export const singleRefundHandlers = defineAdminRoutes({
  "GET /admin/attendees/:attendeeId/refund": handleAdminAttendeeRefundGet,
  "POST /admin/attendees/:attendeeId/refund": handleAttendeeRefund,
});
