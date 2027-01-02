/** The owner's side of a payment failure: facts about the refused checkout,
 * rendered on the failure page for a logged-in owner only. Everyone else —
 * buyers above all — gets the page unchanged. */

import { getAuthenticatedSession } from "#features/auth/session.ts";
import type { StaffDiagnostics } from "#features/http/payment-response.ts";
import { t } from "#i18n";

/** Facts a failure branch knows about the checkout it refused. */
export interface StaffPaymentFacts {
  provider?: string;
  sessionId?: string;
  status?: string;
}

/** Build the diagnostics panel for a payment failure page, or undefined when
 * nobody who can read it is logged in. */
export const staffPaymentDiagnostics = async (
  request: Request | undefined,
  facts: StaffPaymentFacts,
): Promise<StaffDiagnostics | undefined> => {
  if (request === undefined) return;
  const session = await getAuthenticatedSession(request);
  if (session?.adminLevel !== "owner") return;
  const rows = [
    { key: "payment.staff.provider", value: facts.provider },
    { key: "payment.staff.session", value: facts.sessionId },
    { key: "payment.staff.status", value: facts.status },
  ].flatMap(({ key, value }) =>
    value === undefined ? [] : [{ label: t(key), value }],
  );
  return {
    reasons: [
      t("payment.staff.reason_abandoned"),
      t("payment.staff.reason_delay"),
      t("payment.staff.reason_webhook"),
      t("payment.staff.reason_account"),
    ],
    rows,
  };
};
