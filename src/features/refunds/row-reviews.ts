// effects: pure
/** Local payment-row review changes made while a refund fence is held. */

import type { PaymentReviewReason } from "#payment/review.ts";
import type { PaymentReviewChange } from "#payment/row-transitions.ts";
import type { HeldRefundWork, RunFindings } from "./claim.ts";

export const recordReviewChange = (
  findings: RunFindings,
  sessionId: string,
  change: PaymentReviewChange,
): void => {
  // single-assignment-ignore: settlement reads this map after a failure
  findings.reviews.set(sessionId, change);
};

export const resolvePaymentReview = (
  findings: RunFindings,
  sessionId: string,
  reason: PaymentReviewReason,
): void => {
  recordReviewChange(findings, sessionId, {
    kind: "resolved",
    reason: reason.kind,
  });
};

/** Apply this run's exact decisions to the row reviews it started with. */
export const currentPaymentReviews = (
  heldReviews: HeldRefundWork["reviews"],
  findings: RunFindings,
): ReadonlyMap<string, PaymentReviewReason> =>
  new Map([
    ...[...heldReviews].filter(([sessionId, reason]) => {
      const change = findings.reviews.get(sessionId);
      return !(change?.kind === "resolved" && change.reason === reason.kind);
    }),
    ...[...findings.reviews].flatMap(([sessionId, change]) =>
      change.kind === "review" ? ([[sessionId, change.reason]] as const) : [],
    ),
  ]);
