// effects: pure
/**
 * Configurable system limits with environment variable overrides.
 * Missing or invalid values fall back to each limit's default.
 */

import { getEnv } from "#shared/env.ts";
import { DAY_MS } from "#shared/time-constants.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";

/**
 * Parse a string as a positive integer, falling back to the given default
 * if the input is empty, non-numeric, or non-positive.
 */
export const positiveIntOrDefault = (raw: string, fallback: number): number =>
  parsePositiveInt(raw) ?? fallback;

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
  // single-assignment-ignore: Registers tunable limit in module debug table.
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

type LimitRow = readonly [
  envKey: string,
  defaultValue: number,
  label: string,
  unit: string,
];

const HOUR_MS = 60 * 60 * 1000;
const MIN_MS = 60 * 1000;

/* jscpd:ignore-start -- static data, not code */
const LIMIT_SPECS_BEFORE_CSRF = [
  ["MAX_IMAGE_SIZE", 32 * 1024 * 1024, "Max image size", "bytes"],
  ["MAX_ATTACHMENT_SIZE", 25 * 1024 * 1024, "Max attachment size", "bytes"],
  ["MAX_BACKUPS", 30, "Max retained backups", "backups"],
  ["MAX_TEXTAREA_LENGTH", 10_240, "Max textarea length", "chars"],
  ["MAX_FORM_LINES", 1000, "Max attendee-form line items", "lines"],
  ["ATTACHMENT_URL_MAX_AGE_S", 3600, "Attachment URL max age", "seconds"],
  ["SESSION_MAX_AGE_S", 60 * 60 * 24, "Session max age", "seconds"],
] as const satisfies readonly LimitRow[];

const LIMIT_SPECS_BEFORE_PAYMENTS = [
  ["STALE_RESERVATION_MS", 5 * MIN_MS, "Stale reservation threshold", "ms"],
  ["MAX_LOGIN_ATTEMPTS", 5, "Max login attempts", "attempts"],
  ["LOGIN_LOCKOUT_MS", 15 * MIN_MS, "Login lockout duration", "ms"],
  ["MAX_TOKEN_404S", 5, "Max token 404s before lockout", "attempts"],
  ["TOKEN_WINDOW_MS", MIN_MS, "Token 404 window", "ms"],
  ["TOKEN_LOCKOUT_MS", 5 * MIN_MS, "Token lockout duration", "ms"],
  [
    "MAX_BOOKING_ATTEMPTS",
    10,
    "Max booking attempts before lockout",
    "attempts",
  ],
  ["BOOKING_LOCKOUT_MS", 10 * MIN_MS, "Booking lockout duration", "ms"],
  ["MAX_ADDRESS_LOOKUPS", 30, "Max address lookups before lockout", "attempts"],
  [
    "ADDRESS_LOOKUP_LOCKOUT_MS",
    10 * MIN_MS,
    "Address lookup lockout duration",
    "ms",
  ],
  [
    "MAX_APIKEY_ATTEMPTS",
    20,
    "Max failed API-key attempts before lockout",
    "attempts",
  ],
  ["APIKEY_LOCKOUT_MS", 15 * MIN_MS, "API-key lockout duration", "ms"],
] as const satisfies readonly LimitRow[];

const LIMIT_SPECS_BEFORE_CHECKOUT = [
  ["PRUNE_SESSIONS_RETENTION_DAYS", 90, "Prune: sessions retention", "days"],
  [
    "PRUNE_LOGINS_RETENTION_DAYS",
    90,
    "Prune: login-attempts retention",
    "days",
  ],
  ["PRUNE_TOKENS_RETENTION_DAYS", 7, "Prune: token-attempts retention", "days"],
  [
    "PRUNE_SUMUP_RETENTION_HOURS",
    24,
    "Prune: SumUp checkout staging retention",
    "hours",
  ],
  [
    "SUMUP_FIRST_CHECK_HOURS",
    3,
    "SumUp recovery: first check after creation",
    "hours",
  ],
  [
    "SUMUP_RECHECK_HOURS",
    6,
    "SumUp recovery: wait before asking again",
    "hours",
  ],
  [
    "SUMUP_RECOVERY_INTERVAL_MINUTES",
    30,
    "SumUp recovery: how often to look for due checkouts",
    "minutes",
  ],
  [
    "SUMUP_UNANSWERED_AFTER_HOURS",
    24,
    "SumUp recovery: list a still-unanswered checkout after",
    "hours",
  ],
  ["SUMUP_RECOVERY_BATCH", 3, "SumUp recovery: checkouts per run", "checkouts"],
] as const satisfies readonly LimitRow[];

const LIMIT_SPECS_AFTER_CHECKOUT = [
  [
    "PRUNE_UNUSED_STRINGS_RETENTION_DAYS",
    7,
    "Prune: unused encrypted strings retention",
    "days",
  ],
  [
    "PRUNE_CONTACTS_RETENTION_DAYS",
    1825,
    "Prune: contact-preferences retention",
    "days",
  ],
  ["ADDRESS_CACHE_DAYS", 90, "Address lookup cache retention", "days"],
  ["PRUNE_INTERVAL_HOURS", 24, "Prune: run interval", "hours"],
  ["MAINTENANCE_PRUNE_BATCH", 500, "Maintenance prune batch size", "rows"],
  [
    "ACTIVITY_LOG_BACKFILL_BATCH",
    200,
    "Activity-log backfill batch size",
    "rows",
  ],
  ["MAX_EMAIL_TEMPLATES", 1000, "Max saved email templates", "templates"],
  ["SUPPORT_FORM_NAG_DAYS", 7, "Support form repeat-submit notice", "days"],
  ["FORM_STASH_TTL_MS", 15_000, "Form re-fill stash TTL", "ms"],
  ["FORM_STASH_MAX_BYTES", 32 * 1024, "Form re-fill stash max size", "bytes"],
  ["FORM_STASH_MAX_ENTRIES", 100, "Form re-fill stash max entries", "entries"],
] as const satisfies readonly LimitRow[];
/* jscpd:ignore-end */

/** Register an ordered list of plain limits in declaration order. */
const registerLimits = <const T extends readonly LimitRow[]>(
  specs: T,
): Record<T[number][0], number> =>
  Object.fromEntries(
    specs.map(([envKey, defaultValue, label, unit]) => [
      envKey,
      limit(envKey, defaultValue, label, unit),
    ]),
  ) as Record<T[number][0], number>;

/** Minimum length for a new password. */
export const PASSWORD_MIN_LENGTH = 8;

/** Fixed text limit that fits payment metadata. */
export const MAX_INPUT_LENGTH = 250;

/** SMTP refuses an email local part past 64 octets (RFC 5321). */
export const MAX_ADMIN_EMAIL_LOCAL_PART = 64;

export const {
  ATTACHMENT_URL_MAX_AGE_S,
  MAX_ATTACHMENT_SIZE,
  MAX_BACKUPS,
  MAX_FORM_LINES,
  MAX_IMAGE_SIZE,
  MAX_TEXTAREA_LENGTH,
  SESSION_MAX_AGE_S,
} = registerLimits(LIMIT_SPECS_BEFORE_CSRF);

/** Scanner CSRF token validity in seconds (defaults to SESSION_MAX_AGE_S). */
export const SCANNER_CSRF_MAX_AGE_S = computedLimit(
  readLimit("SCANNER_CSRF_MAX_AGE_S", SESSION_MAX_AGE_S),
  SESSION_MAX_AGE_S,
  "SCANNER_CSRF_MAX_AGE_S",
  "Scanner CSRF max age",
  "seconds",
);

export const {
  ADDRESS_LOOKUP_LOCKOUT_MS,
  APIKEY_LOCKOUT_MS,
  BOOKING_LOCKOUT_MS,
  LOGIN_LOCKOUT_MS,
  MAX_ADDRESS_LOOKUPS,
  MAX_APIKEY_ATTEMPTS,
  MAX_BOOKING_ATTEMPTS,
  MAX_LOGIN_ATTEMPTS,
  MAX_TOKEN_404S,
  STALE_RESERVATION_MS,
  TOKEN_LOCKOUT_MS,
  TOKEN_WINDOW_MS,
} = registerLimits(LIMIT_SPECS_BEFORE_PAYMENTS);

/** Longest provider webhook retry window (days). Pruned rows must outlive this. */
export const WEBHOOK_RETRY_WINDOW_DAYS = 3;

/** Days to keep a sealed card order: 24h Stripe checkout, retries, plus one day. */
const CHECKOUT_BUNDLE_RETENTION_DAYS = 1 + WEBHOOK_RETRY_WINDOW_DAYS + 1;
export const CHECKOUT_BUNDLE_RETENTION_MS =
  CHECKOUT_BUNDLE_RETENTION_DAYS * DAY_MS;

/** Payments retention that the prune uses. Rejects values below the retry window. */
export const paymentsRetentionDays = (days: number): number => {
  if (days < WEBHOOK_RETRY_WINDOW_DAYS) {
    throw new Error(
      `PRUNE_PAYMENTS_RETENTION_DAYS=${days} is below the ${WEBHOOK_RETRY_WINDOW_DAYS}-day ` +
        "provider webhook-retry window. A shorter retention can prune a payment's " +
        "idempotency row while the provider is still retrying its webhook, which would " +
        "re-process the session and risk a duplicate refund. Set it to at least " +
        `${WEBHOOK_RETRY_WINDOW_DAYS} (the default is 90).`,
    );
  }
  return Math.max(days, CHECKOUT_BUNDLE_RETENTION_DAYS);
};

/* jscpd:ignore-start -- declarative limit registration and ms conversions */
/** Retention (days) for resolved processed_payments rows (default: 90). */
export const PRUNE_PAYMENTS_RETENTION_DAYS = computedLimit(
  paymentsRetentionDays(readLimit("PRUNE_PAYMENTS_RETENTION_DAYS", 90)),
  90,
  "PRUNE_PAYMENTS_RETENTION_DAYS",
  "Prune: payments retention",
  "days",
);

export const {
  PRUNE_LOGINS_RETENTION_DAYS,
  PRUNE_SESSIONS_RETENTION_DAYS,
  PRUNE_SUMUP_RETENTION_HOURS,
  PRUNE_TOKENS_RETENTION_DAYS,
  SUMUP_FIRST_CHECK_HOURS,
  SUMUP_RECHECK_HOURS,
  SUMUP_RECOVERY_BATCH,
  SUMUP_RECOVERY_INTERVAL_MINUTES,
  SUMUP_UNANSWERED_AFTER_HOURS,
} = registerLimits(LIMIT_SPECS_BEFORE_CHECKOUT);
/* jscpd:ignore-end */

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

/** Unpaid checkout window in minutes (default: 60, bounded to 30..1440 for Stripe). */
export const CHECKOUT_WINDOW_MINUTES = computedLimit(
  assertCheckoutWindowSafe(readLimit("CHECKOUT_WINDOW_MINUTES", 60)),
  60,
  "CHECKOUT_WINDOW_MINUTES",
  "Checkout: unpaid payment window",
  "minutes",
);

export const {
  ACTIVITY_LOG_BACKFILL_BATCH,
  ADDRESS_CACHE_DAYS,
  FORM_STASH_MAX_BYTES,
  FORM_STASH_MAX_ENTRIES,
  FORM_STASH_TTL_MS,
  MAINTENANCE_PRUNE_BATCH,
  MAX_EMAIL_TEMPLATES,
  PRUNE_CONTACTS_RETENTION_DAYS,
  PRUNE_INTERVAL_HOURS,
  PRUNE_UNUSED_STRINGS_RETENTION_DAYS,
  SUPPORT_FORM_NAG_DAYS,
} = registerLimits(LIMIT_SPECS_AFTER_CHECKOUT);
/* jscpd:ignore-start -- declarative millisecond conversion constants */
export const CHECKOUT_WINDOW_MS = CHECKOUT_WINDOW_MINUTES * MIN_MS;
export const ACTIVITY_LOG_BACKFILL_INTERVAL_MS =
  readLimit("ACTIVITY_LOG_BACKFILL_INTERVAL_SECONDS", 60) * 1000;
export const PRUNE_INTERVAL_MS = PRUNE_INTERVAL_HOURS * HOUR_MS;
export const PRUNE_PAYMENTS_RETENTION_MS =
  PRUNE_PAYMENTS_RETENTION_DAYS * DAY_MS;
export const PRUNE_SESSIONS_RETENTION_MS =
  PRUNE_SESSIONS_RETENTION_DAYS * DAY_MS;
export const PRUNE_LOGINS_RETENTION_MS = PRUNE_LOGINS_RETENTION_DAYS * DAY_MS;
export const PRUNE_TOKENS_RETENTION_MS = PRUNE_TOKENS_RETENTION_DAYS * DAY_MS;
export const PRUNE_SUMUP_RETENTION_MS = PRUNE_SUMUP_RETENTION_HOURS * HOUR_MS;
export const SUMUP_FIRST_CHECK_MS = SUMUP_FIRST_CHECK_HOURS * HOUR_MS;
export const SUMUP_RECHECK_MS = SUMUP_RECHECK_HOURS * HOUR_MS;
export const SUMUP_UNANSWERED_AFTER_MS = SUMUP_UNANSWERED_AFTER_HOURS * HOUR_MS;
export const SUMUP_RECOVERY_INTERVAL_MS =
  SUMUP_RECOVERY_INTERVAL_MINUTES * MIN_MS;
export const PRUNE_UNUSED_STRINGS_RETENTION_MS =
  PRUNE_UNUSED_STRINGS_RETENTION_DAYS * DAY_MS;
export const PRUNE_CONTACTS_RETENTION_MS =
  PRUNE_CONTACTS_RETENTION_DAYS * DAY_MS;
export const ADDRESS_CACHE_MS = ADDRESS_CACHE_DAYS * DAY_MS;
/* jscpd:ignore-end */

/** The debug-page display list, derived from the limit declarations above. */
export const LIMIT_ENTRIES: readonly LimitEntry[] = REGISTRY;
