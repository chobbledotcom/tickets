/**
 * What a browser callback logs and shows when its checkout session goes
 * nowhere. The success redirect and the cancel page share these, so a buyer
 * reads the same refusal on both.
 */

import { staffPaymentDiagnostics } from "#features/api/payment-processing/staff-diagnostics.ts";
import { paymentErrorResponse } from "#features/payment-response.ts";
import { t } from "#i18n";
import { ErrorCode, logError } from "#shared/logger.ts";

/** Makes a logger that records a payment-session error, prefixed with the
 * payment step it happened on (for example "redirect", "cancel"). */
export const paymentSessionErrorLogger =
  (step: string): ((detail: string) => void) =>
  (detail: string): void =>
    logError({
      code: ErrorCode.PAYMENT_SESSION,
      detail: `[${step}] ${detail}`,
    });

/** The provider knows no session of ours by this id. An owner who reached the
 * page through a browser request also gets the session id. */
export const sessionNotFoundPage = async (
  log: (detail: string) => void,
  sessionId: string,
  request?: Request,
): Promise<Response> => {
  log(`Session not found (session=${sessionId})`);
  return paymentErrorResponse(
    t("payment.error.session_not_found"),
    400,
    await staffPaymentDiagnostics(request, { sessionId }),
  );
};
