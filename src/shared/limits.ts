// effects: pure
/**
 * Configurable system limits with environment variable overrides.
 * Missing or invalid values fall back to each limit's default.
 */

import { getEnv } from "#shared/env.ts";
import { DAY_MS } from "#shared/time-constants.ts";

/**
 * Parse a string as a positive integer, falling back to the given default
 * if the input is empty, non-numeric, or non-positive.
 */
export const positiveIntOrDefault = (raw: string, fallback: number): number => {
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

/**
 * Read a limit from an env var with a fallback default.
 * Returns the env value when it parses to a positive integer, otherwise the default.
 */
export const readLimit = (envKey: string, defaultValue: number): number => {
  const raw = getEnv(envKey);
  if (raw === undefined) return defaultValue;
  return positiveIntOrDefault(raw, defaultValue);
};

type LimitEntry = {
  readonly label: string;
  readonly envKey: string;
  readonly defaultValue: number;
  readonly current: number;
  readonly unit: string;
};

const REGISTRY: LimitEntry[] = [];

/** Register a computed limit in the debug table and return its value. */
const computedLimit = (
  current: number,
  defaultValue: number,
  envKey: string,
  label: string,
  unit: string,
): number => {
  REGISTRY.push({ current, defaultValue, envKey, label, unit });
  return current;
};

/** Declare a tunable limit, register it in the debug table, and return it. */
export const limit = (
  envKey: string,
  defaultValue: number,
  label: string,
  unit: string,
): number =>
  computedLimit(
    readLimit(envKey, defaultValue),
    defaultValue,
    envKey,
    label,
    unit,
  );

/** Maximum image file size in bytes (default: 32MB). */
export const MAX_IMAGE_SIZE = limit(
  "MAX_IMAGE_SIZE",
  32 * 1024 * 1024,
  "Max image size",
  "bytes",
);

/** Maximum attachment file size in bytes (default: 25MB) */
export const MAX_ATTACHMENT_SIZE = limit(
  "MAX_ATTACHMENT_SIZE",
  25 * 1024 * 1024,
  "Max attachment size",
  "bytes",
);

/** Maximum retained database backups per database (default: 30). */
export const MAX_BACKUPS = limit(
  "MAX_BACKUPS",
  30,
  "Max retained backups",
  "backups",
);

/** Maximum textarea length in characters (default: 10240). */
export const MAX_TEXTAREA_LENGTH = limit(
  "MAX_TEXTAREA_LENGTH",
  10_240,
  "Max textarea length",
  "chars",
);

/** Minimum length for a new password. */
export const PASSWORD_MIN_LENGTH = 8;

/** Fixed text limit that fits payment metadata. */
export const MAX_INPUT_LENGTH = 250;

/** SMTP refuses an email local part past 64 octets (RFC 5321). */
export const MAX_ADMIN_EMAIL_LOCAL_PART = 64;

/** Maximum line items one attendee-form submission can declare (default: 1000). */
export const MAX_FORM_LINES = limit(
  "MAX_FORM_LINES",
  1000,
  "Max attendee-form line items",
  "lines",
);

/** Signed attachment URL validity in seconds (default: 3600). */
export const ATTACHMENT_URL_MAX_AGE_S = limit(
  "ATTACHMENT_URL_MAX_AGE_S",
  3600,
  "Attachment URL max age",
  "seconds",
);

/** Admin session cookie max-age in seconds (default: 86400 = 24 hours) */
export const SESSION_MAX_AGE_S = limit(
  "SESSION_MAX_AGE_S",
  60 * 60 * 24,
  "Session max age",
  "seconds",
);

/** Scanner CSRF token validity in seconds (defaults to SESSION_MAX_AGE_S). */
export const SCANNER_CSRF_MAX_AGE_S = computedLimit(
  readLimit("SCANNER_CSRF_MAX_AGE_S", SESSION_MAX_AGE_S),
  SESSION_MAX_AGE_S,
  "SCANNER_CSRF_MAX_AGE_S",
  "Scanner CSRF max age",
  "seconds",
);

/** Threshold for abandoned payment reservations in ms (default: 300000 = 5 min) */
export const STALE_RESERVATION_MS = limit(
  "STALE_RESERVATION_MS",
  5 * 60 * 1000,
  "Stale reservation threshold",
  "ms",
);

/** Max failed login attempts before lockout (default: 5). */
export const MAX_LOGIN_ATTEMPTS = limit(
  "MAX_LOGIN_ATTEMPTS",
  5,
  "Max login attempts",
  "attempts",
);

/** Lockout duration after max failed logins in ms (default: 900000). */
export const LOGIN_LOCKOUT_MS = limit(
  "LOGIN_LOCKOUT_MS",
  15 * 60 * 1000,
  "Login lockout duration",
  "ms",
);

/** Max distinct 404s on token URLs within the window (default: 5). */
export const MAX_TOKEN_404S = limit(
  "MAX_TOKEN_404S",
  5,
  "Max token 404s before lockout",
  "attempts",
);

/** Sliding window for counting distinct 404s in ms (default: 60000). */
export const TOKEN_WINDOW_MS = limit(
  "TOKEN_WINDOW_MS",
  60 * 1000,
  "Token 404 window",
  "ms",
);

/** Lockout duration after max token 404s in ms (default: 300000). */
export const TOKEN_LOCKOUT_MS = limit(
  "TOKEN_LOCKOUT_MS",
  5 * 60 * 1000,
  "Token lockout duration",
  "ms",
);

/** Max booking submissions per IP before lockout (default: 10). */
export const MAX_BOOKING_ATTEMPTS = limit(
  "MAX_BOOKING_ATTEMPTS",
  10,
  "Max booking attempts before lockout",
  "attempts",
);

/** Lockout duration after max booking submissions in ms (default: 600000). */
export const BOOKING_LOCKOUT_MS = limit(
  "BOOKING_LOCKOUT_MS",
  10 * 60 * 1000,
  "Booking lockout duration",
  "ms",
);

/** Max address lookups per IP before lockout (default: 30). */
export const MAX_ADDRESS_LOOKUPS = limit(
  "MAX_ADDRESS_LOOKUPS",
  30,
  "Max address lookups before lockout",
  "attempts",
);

/** Lockout duration after max address lookups in ms (default: 600000). */
export const ADDRESS_LOOKUP_LOCKOUT_MS = limit(
  "ADDRESS_LOOKUP_LOCKOUT_MS",
  10 * 60 * 1000,
  "Address lookup lockout duration",
  "ms",
);

/** Max failed API-key auth attempts per IP before lockout (default: 20). */
export const MAX_APIKEY_ATTEMPTS = limit(
  "MAX_APIKEY_ATTEMPTS",
  20,
  "Max failed API-key attempts before lockout",
  "attempts",
);

/** Lockout duration after max failed API-key attempts in ms (default: 900000). */
export const APIKEY_LOCKOUT_MS = limit(
  "APIKEY_LOCKOUT_MS",
  15 * 60 * 1000,
  "API-key lockout duration",
  "ms",
);

/** Longest provider webhook retry window (days). Pruned payment rows must outlive this. */
export const WEBHOOK_RETRY_WINDOW_DAYS = 3;

/** Reject payments retention shorter than the provider webhook retry window. */
export const assertPaymentsRetentionSafe = (days: number): number => {
  if (days < WEBHOOK_RETRY_WINDOW_DAYS) {
    throw new Error(
      `PRUNE_PAYMENTS_RETENTION_DAYS=${days} is below the ${WEBHOOK_RETRY_WINDOW_DAYS}-day ` +
        "provider webhook-retry window. A shorter retention can prune a payment's " +
        "idempotency row while the provider is still retrying its webhook, which would " +
        "re-process the session and risk a duplicate refund. Set it to at least " +
        `${WEBHOOK_RETRY_WINDOW_DAYS} (the default is 90).`,
    );
  }
  return days;
};

/** Retention (days) for resolved processed_payments rows (default: 90). Floored
 * at WEBHOOK_RETRY_WINDOW_DAYS so payment replay rows always outlive the provider
 * webhook-retry window (a too-short value throws at startup). */
export const PRUNE_PAYMENTS_RETENTION_DAYS = computedLimit(
  assertPaymentsRetentionSafe(readLimit("PRUNE_PAYMENTS_RETENTION_DAYS", 90)),
  90,
  "PRUNE_PAYMENTS_RETENTION_DAYS",
  "Prune: payments retention",
  "days",
);

/** Retention (days) past expiry for sessions rows (default: 90) */
export const PRUNE_SESSIONS_RETENTION_DAYS = limit(
  "PRUNE_SESSIONS_RETENTION_DAYS",
  90,
  "Prune: sessions retention",
  "days",
);

/** Retention (days) past lockout for login_attempts rows (default: 90) */
export const PRUNE_LOGINS_RETENTION_DAYS = limit(
  "PRUNE_LOGINS_RETENTION_DAYS",
  90,
  "Prune: login-attempts retention",
  "days",
);

/** Retention (days) past last attempt for token_attempts rows (default: 7). */
export const PRUNE_TOKENS_RETENTION_DAYS = limit(
  "PRUNE_TOKENS_RETENTION_DAYS",
  7,
  "Prune: token-attempts retention",
  "days",
);

/** Retention (hours) for sumup_checkouts staging rows (default: 24). */
export const PRUNE_SUMUP_RETENTION_HOURS = limit(
  "PRUNE_SUMUP_RETENTION_HOURS",
  24,
  "Prune: SumUp checkout staging retention",
  "hours",
);

/** Delay (hours) before first SumUp recovery check after creation (default: 3). */
export const SUMUP_FIRST_CHECK_HOURS = limit(
  "SUMUP_FIRST_CHECK_HOURS",
  3,
  "SumUp recovery: first check after creation",
  "hours",
);

/** Delay (hours) before rechecking an unsettled SumUp checkout (default: 6). */
export const SUMUP_RECHECK_HOURS = limit(
  "SUMUP_RECHECK_HOURS",
  6,
  "SumUp recovery: wait before asking again",
  "hours",
);

/** Interval (minutes) between SumUp recovery scans (default: 30). */
export const SUMUP_RECOVERY_INTERVAL_MINUTES = limit(
  "SUMUP_RECOVERY_INTERVAL_MINUTES",
  30,
  "SumUp recovery: how often to look for due checkouts",
  "minutes",
);

/** Age (hours) after which an unanswered SumUp checkout alerts operators (default: 24). */
export const SUMUP_UNANSWERED_AFTER_HOURS = limit(
  "SUMUP_UNANSWERED_AFTER_HOURS",
  24,
  "SumUp recovery: list a still-unanswered checkout after",
  "hours",
);

/** Max SumUp checkouts processed per recovery run (default: 3). */
export const SUMUP_RECOVERY_BATCH = limit(
  "SUMUP_RECOVERY_BATCH",
  3,
  "SumUp recovery: checkouts per run",
  "checkouts",
);

/** Reject checkout windows outside Stripe's 30-minute to 24-hour expires_at range. */
export const assertCheckoutWindowSafe = (minutes: number): number => {
  const max = 24 * 60;
  if (minutes < 30 || minutes > max) {
    throw new Error(
      `CHECKOUT_WINDOW_MINUTES=${minutes} is outside Stripe's allowed ` +
        "expires_at range of 30 minutes to 24 hours. Stripe refuses a " +
        "checkout session whose expiry sits outside that range, so the site " +
        `could not take Stripe payments. Set it between 30 and ${max} ` +
        "(the default is 60).",
    );
  }
  return minutes;
};

/** Unpaid checkout window in minutes (default: 60; bounded to 30..1440 for Stripe). */
export const CHECKOUT_WINDOW_MINUTES = computedLimit(
  assertCheckoutWindowSafe(readLimit("CHECKOUT_WINDOW_MINUTES", 60)),
  60,
  "CHECKOUT_WINDOW_MINUTES",
  "Checkout: unpaid payment window",
  "minutes",
);

/** Computed: the checkout window in milliseconds. */
export const CHECKOUT_WINDOW_MS = CHECKOUT_WINDOW_MINUTES * 60 * 1000;

/** Retention (days) for unattached encrypted string rows (default: 7). */
export const PRUNE_UNUSED_STRINGS_RETENTION_DAYS = limit(
  "PRUNE_UNUSED_STRINGS_RETENTION_DAYS",
  7,
  "Prune: unused encrypted strings retention",
  "days",
);

/** Retention (days) past last contact activity for contact_preferences (default: 1825). */
export const PRUNE_CONTACTS_RETENTION_DAYS = limit(
  "PRUNE_CONTACTS_RETENTION_DAYS",
  1825,
  "Prune: contact-preferences retention",
  "days",
);

/** Retention (days) for cached address-lookup results (default: 90). */
export const ADDRESS_CACHE_DAYS = limit(
  "ADDRESS_CACHE_DAYS",
  90,
  "Address lookup cache retention",
  "days",
);

/** Interval (hours) between prune runs (default: 24). */
export const PRUNE_INTERVAL_HOURS = limit(
  "PRUNE_INTERVAL_HOURS",
  24,
  "Prune: run interval",
  "hours",
);

export const MAINTENANCE_PRUNE_BATCH = limit(
  "MAINTENANCE_PRUNE_BATCH",
  500,
  "Maintenance prune batch size",
  "rows",
);

/** Rows re-encrypted per activity-log backfill batch (default: 200). */
export const ACTIVITY_LOG_BACKFILL_BATCH = limit(
  "ACTIVITY_LOG_BACKFILL_BATCH",
  200,
  "Activity-log backfill batch size",
  "rows",
);

/** Minimum gap (ms) between activity-log backfill batches (default: 60000). */
export const ACTIVITY_LOG_BACKFILL_INTERVAL_MS =
  readLimit("ACTIVITY_LOG_BACKFILL_INTERVAL_SECONDS", 60) * 1000;
/** Maximum saved email templates (default: 1000). */
export const MAX_EMAIL_TEMPLATES = limit(
  "MAX_EMAIL_TEMPLATES",
  1000,
  "Max saved email templates",
  "templates",
);

/** Days to show the support-form repeat-submit notice (default: 7). */
export const SUPPORT_FORM_NAG_DAYS = limit(
  "SUPPORT_FORM_NAG_DAYS",
  7,
  "Support form repeat-submit notice",
  "days",
);
/** Computed: prune interval in ms. */
export const PRUNE_INTERVAL_MS = PRUNE_INTERVAL_HOURS * 60 * 60 * 1000;

/** Computed: retention windows in ms. */
export const PRUNE_PAYMENTS_RETENTION_MS =
  PRUNE_PAYMENTS_RETENTION_DAYS * DAY_MS;
export const PRUNE_SESSIONS_RETENTION_MS =
  PRUNE_SESSIONS_RETENTION_DAYS * DAY_MS;
export const PRUNE_LOGINS_RETENTION_MS = PRUNE_LOGINS_RETENTION_DAYS * DAY_MS;
export const PRUNE_TOKENS_RETENTION_MS = PRUNE_TOKENS_RETENTION_DAYS * DAY_MS;
export const PRUNE_SUMUP_RETENTION_MS =
  PRUNE_SUMUP_RETENTION_HOURS * 60 * 60 * 1000;
export const SUMUP_FIRST_CHECK_MS = SUMUP_FIRST_CHECK_HOURS * 60 * 60 * 1000;
export const SUMUP_RECHECK_MS = SUMUP_RECHECK_HOURS * 60 * 60 * 1000;
export const SUMUP_UNANSWERED_AFTER_MS =
  SUMUP_UNANSWERED_AFTER_HOURS * 60 * 60 * 1000;
export const SUMUP_RECOVERY_INTERVAL_MS =
  SUMUP_RECOVERY_INTERVAL_MINUTES * 60 * 1000;
export const PRUNE_UNUSED_STRINGS_RETENTION_MS =
  PRUNE_UNUSED_STRINGS_RETENTION_DAYS * DAY_MS;
export const PRUNE_CONTACTS_RETENTION_MS =
  PRUNE_CONTACTS_RETENTION_DAYS * DAY_MS;
export const ADDRESS_CACHE_MS = ADDRESS_CACHE_DAYS * DAY_MS;

/** Form re-fill stash TTL in ms (default: 15000). */
export const FORM_STASH_TTL_MS = limit(
  "FORM_STASH_TTL_MS",
  15_000,
  "Form re-fill stash TTL",
  "ms",
);

/** Largest serialized form body (bytes) eligible for the stash (default: 32768). */
export const FORM_STASH_MAX_BYTES = limit(
  "FORM_STASH_MAX_BYTES",
  32 * 1024,
  "Form re-fill stash max size",
  "bytes",
);

/** Maximum stashed form bodies retained per isolate (default: 100). */
export const FORM_STASH_MAX_ENTRIES = limit(
  "FORM_STASH_MAX_ENTRIES",
  100,
  "Form re-fill stash max entries",
  "entries",
);
/** The debug-page display list, derived from the limit declarations above. */
export const LIMIT_ENTRIES: readonly LimitEntry[] = REGISTRY;
