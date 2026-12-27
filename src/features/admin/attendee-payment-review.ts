/** Owner acknowledgement of the exact durable payment-review work they saw. */

import { getFirstBooking } from "#db/attendees/queries.ts";
import {
  acknowledgeCurrentPaymentReview,
  paymentReviewPart,
} from "#db/payment-review.ts";
import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import { adminRedirect, errorRedirect } from "#features/response.ts";
import { t } from "#i18n";
import type { PaymentWorkStatus } from "#payment/admit-move.ts";
import { adminPaymentReviewPage } from "#templates/admin/attendees.tsx";
import {
  attendeeActions,
  attendeeActionUrlWithReturn,
} from "./attendees-route-helpers.ts";

const ACTION = "payment-review";

const REVIEW_GUARD = {
  clear: "admin.attendees.payment_review_none",
  moving: "admin.attendees.payment_review_in_progress",
  needs_money_record: "admin.attendees.payment_review_none",
  needs_provider_recovery: "admin.attendees.payment_review_none",
  needs_review: null,
} satisfies Record<PaymentWorkStatus, string | null>;

const reviewError = (
  attendeeId: number,
  returnUrl: string,
  messageKey: string,
): Response =>
  errorRedirect(
    attendeeActionUrlWithReturn(attendeeId, ACTION, returnUrl),
    t(messageKey),
  );

const handlePaymentReviewGet = attendeeActions[ACTION].page(
  "/admin/attendees/:attendeeId/payment-review",
  paymentReviewPart,
  (_data, paymentReview) => {
    const messageKey = REVIEW_GUARD[paymentReview.status];
    return {
      reason: messageKey === null ? null : t(messageKey),
      render: ({ attendee }, session, returnUrl, error) =>
        adminPaymentReviewPage(
          {
            attendee,
            reviewIdentity:
              paymentReview.status === "needs_review"
                ? paymentReview.identity
                : null,
          },
          session,
          returnUrl,
          error,
        ),
    };
  },
);

const handlePaymentReviewPost = attendeeActions[ACTION].verified(
  "/admin/attendees/:attendeeId/payment-review",
  "payment review",
  async ({ attendee }, form) => {
    const booking = await getFirstBooking(attendee.id);
    const result = await acknowledgeCurrentPaymentReview({
      attendeeId: attendee.id,
      listingId: booking?.listingId ?? null,
      reviewIdentity: form.getString("reviewIdentity"),
    });
    const returnUrl = form.getString("returnUrl");
    const reviewNotice = (message: string, level?: "info") =>
      adminRedirect(
        "attendeeActions",
        { attendeeId: attendee.id },
        message,
        true,
        {
          form,
          ...(level ? { level } : {}),
        },
      );
    switch (result.kind) {
      case "acknowledged":
        return reviewNotice(t("success.payment_reviewed"));
      case "already_acknowledged":
        return reviewNotice(
          t("admin.attendees.payment_review_already_acknowledged"),
          "info",
        );
      case "review_changed":
        return reviewError(
          attendee.id,
          returnUrl,
          "admin.attendees.payment_review_changed",
        );
      case "nothing_to_review":
        return reviewNotice(t("admin.attendees.payment_review_none"), "info");
      case "claim_in_progress":
        return reviewError(
          attendee.id,
          returnUrl,
          "admin.attendees.payment_review_in_progress",
        );
    }
  },
);

export const paymentReviewHandlers = defineAdminRoutes({
  "GET /admin/attendees/:attendeeId/payment-review": handlePaymentReviewGet,
  "POST /admin/attendees/:attendeeId/payment-review": handlePaymentReviewPost,
});
