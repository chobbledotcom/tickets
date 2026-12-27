// effects: pure
import type { ProviderRefundOwnerChoice } from "#db/provider-refund-case-resolution.ts";

/** The refund case action that checks the provider again without a decision. */
export const REFUND_CHECK = "check_again";

/** The automatic refund case action for a payment the provider recorded. */
export const REFUND_RECORDED = "money_recorded";

/** Each owner refund decision with its radio label and activity log message. */
export const REFUND_OWNER_CHOICES = {
  [REFUND_RECORDED]: {
    label: "privacy.refunds.recorded_choice",
    log: "privacy.refunds.log_money_recorded",
  },
  provider_confirmed_not_sent: {
    label: "privacy.refunds.choice_not_sent",
    log: "privacy.refunds.log_not_sent",
  },
  provider_confirmed_returned: {
    label: "privacy.refunds.choice_returned",
    log: "privacy.refunds.log_returned",
  },
} as const satisfies Record<
  ProviderRefundOwnerChoice,
  { label: string; log: string }
>;
