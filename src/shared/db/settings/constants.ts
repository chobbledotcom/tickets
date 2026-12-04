// effects: pure
/**
 * Field-length limits and helpers for settings whose stored value carries an
 * API-secret prefix. Kept narrow so callers that only need a limit (such as a
 * form field's `maxlength`) do not pull in the whole settings namespace.
 */

export const MAX_EMAIL_TEMPLATE_LENGTH = 51_200;

/**
 * Classify a Stripe secret key by its `sk_test_` / `sk_live_` prefix. Empty or
 * unrecognized keys yield null. A SumUp key starts `sup_sk_` whichever account
 * it belongs to, so a key names no mode for SumUp: SumUp separates test from
 * live by merchant account.
 */
export const keyModeOf = (key: string): "test" | "live" | null =>
  key.startsWith("sk_test_")
    ? "test"
    : key.startsWith("sk_live_")
      ? "live"
      : null;
