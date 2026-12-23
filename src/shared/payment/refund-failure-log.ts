import { providerFailureOf } from "#payment/provider-failures.ts";
import type { RefundAttemptResult } from "#payment/refund-attempt.ts";
import { type ErrorCodeType, logError } from "#shared/logger.ts";

type FailedRefundOutcome = Extract<
  RefundAttemptResult,
  { kind: "not_sent" | "rejected" | "uncertain" }
>;

/** Log one failed refund send, whether or not the provider owns the failure. */
export const loggedRefundFailure =
  <Outcome extends FailedRefundOutcome>(
    code: ErrorCodeType,
    classify: (error: unknown) => Outcome | undefined,
  ) =>
  (error: unknown): Outcome | undefined => {
    const failure = classify(error);
    logError({
      code,
      detail: failure
        ? `outcome=${failure.kind} reason=${failure.reason}`
        : "outcome=thrown reason=internal_error",
      error,
    });
    return failure;
  };

/** Log one refund failure classified through the shared transport table. */
export const loggedProviderRefundFailure = (code: ErrorCodeType) =>
  loggedRefundFailure(code, (error) => providerFailureOf(error)?.refund);
