/**
 * Shared helpers for payment provider implementations.
 * Eliminates duplication between stripe.ts/square.ts and their provider adapters.
 */

import { signedEdgeFor } from "#booking/signed-metadata.ts";
import { hmacHash } from "#crypto/hashing.ts";
import { sealCheckoutBundle } from "#db/checkout-bundles.ts";
import { settingsRead as settings } from "#db/settings/read.ts";
import { lazyRef, map } from "#fp";
import type {
  BookingIntent,
  BookingItem,
  ModifierRef,
} from "#shared/booking-intent.ts";
import { getEffectiveDomain } from "#shared/config.ts";
import {
  type ErrorCodeType,
  type LogCategory,
  logDebug,
  logError,
} from "#shared/logger.ts";
import { namedError } from "#shared/named-error.ts";
import {
  PAYMENT_PROVIDERS,
  type PaymentProviderMeta,
} from "#shared/payment-providers.ts";
import { withPriceProof } from "#shared/payment-signature.ts";
import type {
  CheckoutIntent,
  CheckoutSessionResult,
  WebhookEvent,
  WebhookVerifyResult,
} from "#shared/payments.ts";
import { parseDateMs } from "#shared/time-constants.ts";
import type { ContactInfo, PaymentProviderType } from "#types";

/** Normalise a provider timestamp to canonical ISO 8601, or undefined when invalid. */
export const toCanonicalIso = (
  value: string | undefined,
): string | undefined => {
  if (value === undefined) return;
  const ms = parseDateMs(value);
  return ms === null ? undefined : new Date(ms).toISOString();
};

/** Error subclass for user-facing payment validation errors (e.g. invalid phone number).
 * These propagate to the user through the guarded runners. */
export class PaymentUserError extends namedError("PaymentUserError") {}

interface AsyncErrorHandling {
  errorDetail?: ((err: unknown) => string) | undefined;
  replaceError?: ((err: unknown) => Error) | undefined;
  shouldPropagate?: ((err: unknown) => boolean) | undefined;
}

const guardedWithValue =
  <Value>(
    getValue: () => Value | null | Promise<Value | null>,
    {
      errorDetail = (err) => (err instanceof Error ? err.message : "unknown"),
      replaceError,
      shouldPropagate = () => false,
    }: AsyncErrorHandling = {},
  ) =>
  async <T>(
    fn: (value: Value) => Promise<T>,
    errorCode: ErrorCodeType,
  ): Promise<T | null> => {
    const value = await getValue();
    if (value === null) return null;
    try {
      return await fn(value);
    } catch (err) {
      if (replaceError !== undefined) throw replaceError(err);
      if (err instanceof PaymentUserError || shouldPropagate(err)) throw err;
      logError({ code: errorCode, detail: errorDetail(err) });
      return null;
    }
  };

/** Cache a provider API client keyed on its config; returns null when unconfigured. */
export const cachedClientFactory = <Config, Client>(opts: {
  provider: LogCategory;
  missingMessage: string;
  getConfig: () => Config | null;
  isSameConfig: (a: Config, b: Config) => boolean;
  create: (config: Config) => Client | Promise<Client>;
  createMessage?: (config: Config) => string;
}): { getClient: () => Promise<Client | null>; reset: () => void } => {
  type Entry = { client: Client; config: Config };
  const [getCache, setCache] = lazyRef<Entry | null>(() => null);
  const getClient = async (): Promise<Client | null> => {
    const config = opts.getConfig();
    if (config === null) {
      logDebug(opts.provider, opts.missingMessage);
      return null;
    }
    const cached = getCache();
    if (cached && opts.isSameConfig(cached.config, config)) {
      logDebug(opts.provider, `Using cached ${opts.provider} client`);
      return cached.client;
    }
    logDebug(
      opts.provider,
      opts.createMessage?.(config) ?? `Creating new ${opts.provider} client`,
    );
    const client = await opts.create(config);
    setCache({ client, config });
    return client;
  };
  return { getClient, reset: () => setCache(null) };
};

/** Run an operation with a lazily-resolved client, or return null on failure. */
export type ClientRunner<Client> = <T>(
  fn: (value: Client) => Promise<T>,
  errorCode: ErrorCodeType,
) => Promise<T | null>;

/** Build a ClientRunner over a lazy client resolver. */
export const createWithClient = <Client>(
  getClient: () => Client | null | Promise<Client | null>,
  errorHandling: AsyncErrorHandling = {},
): ClientRunner<Client> => guardedWithValue(getClient, errorHandling);

/** Convert registration line items to compact, edge-tagged booking items (v2). */
export const toBookingItems = (intent: CheckoutIntent): BookingItem[] => {
  const foldedChildIds = new Set(
    (intent.allocations ?? []).map((a) => a.childId),
  );
  return map(
    (i: CheckoutIntent["items"][number]): BookingItem => ({
      e: i.listingId,
      p: i.unitPrice * i.quantity,
      q: i.quantity,
      ...signedEdgeFor(i.packageGroupId, foldedChildIds.has(i.listingId)),
    }),
  )(intent.items);
};

/** One metadata entry, or none when the value is missing or blank. */
const entry = (
  name: string,
  value: string | null | undefined,
): Record<string, string> => (value ? { [name]: value } : {});

/** A list as one JSON entry, or none when the list is missing or empty. */
const listEntry = (
  name: string,
  list: readonly unknown[] | undefined,
): Record<string, string> =>
  list?.length ? { [name]: JSON.stringify(list) } : {};

/** Spread truthy optional contact/date fields into metadata. */
const optionalFields = (
  intent: Partial<
    Pick<ContactInfo, "phone" | "address" | "special_instructions">
  > & { date: string | null; dayCount?: number | undefined },
): Record<string, string> => ({
  ...entry("phone", intent.phone),
  ...entry("address", intent.address),
  ...entry("special_instructions", intent.special_instructions),
  ...entry("date", intent.date),
  ...entry("day_count", intent.dayCount ? String(intent.dayCount) : null),
});

/** Serialize a per-listing answer map for metadata, or nothing when it is empty. */
const answerIdsField = (
  byListing?: Record<string, number[]>,
): Record<string, string> =>
  byListing && Object.keys(byListing).length > 0
    ? { answer_ids: JSON.stringify(byListing) }
    : {};

/** Convert single-listing answerIds to the per-listing format used in metadata */
export const singleListingAnswerIds = (
  listingId: number,
  answerIds?: number[],
): Record<string, number[]> | undefined =>
  answerIds?.length ? { [String(listingId)]: answerIds } : undefined;

/**
 * The order of a checkout as the record the webhook reads back. The plain
 * `siteToken` is hashed FIRST, so no stored copy is usable at /renew.
 */
const orderRecord = async (
  intent: CheckoutIntent,
): Promise<Record<string, string>> => {
  const modifiers = toModifierRefs(intent.modifiers);
  const siteTokenIndex = intent.siteToken
    ? await hmacHash(intent.siteToken)
    : undefined;
  const {
    modifiers: _modifiers,
    siteToken: _siteToken,
    thankYouUrl,
    textAnswers,
    ...intentRest
  } = intent;
  const record = buildMetadata({
    ...intentRest,
    items: toBookingItems(intent),
    taxPolicy: intent.taxPolicy ?? settings.tax,
    ...(thankYouUrl !== undefined ? { thankYouUrl } : {}),
    ...(modifiers !== undefined ? { modifiers } : {}),
    ...(siteTokenIndex !== undefined ? { siteTokenIndex } : {}),
  });
  if (textAnswers !== undefined) {
    record.checkout_text_answers = JSON.stringify(textAnswers);
  }
  return record;
};

/**
 * Card provider metadata: a token for the sealed order and the first listing
 * for lost-order alerts. Both are signed, so the token cannot be swapped.
 */
const sealedOrderMetadata = async (
  record: Record<string, string>,
  intent: CheckoutIntent,
): Promise<Record<string, string>> => ({
  _origin: record._origin!,
  bundle: await sealCheckoutBundle(record),
  listing: String(intent.items[0]!.listingId),
});

/**
 * Build a checkout's signed metadata for the given provider. A provider that
 * keeps no order of its own gets the whole order sealed in our database, and
 * its metadata holds only the token, so no cap on metadata can refuse an
 * order. A provider whose checkout is staged locally already holds the order
 * (SumUp), so the record goes there whole.
 */
export const assembleCheckoutMetadata = async (
  providerType: PaymentProviderType,
  intent: CheckoutIntent,
  total: number,
): Promise<Record<string, string>> => {
  const record = await orderRecord(intent);
  const { orderCarrier }: PaymentProviderMeta = PAYMENT_PROVIDERS[providerType];
  return withPriceProof(
    orderCarrier === "sealed-bundle"
      ? await sealedOrderMetadata(record, intent)
      : record,
    total,
  );
};

/** Compact resolved modifier specs to `{ i, q }` id/quantity references. */
export const toModifierRefs = (
  specs: CheckoutIntent["modifiers"],
): ModifierRef[] | undefined =>
  specs && specs.length > 0
    ? specs.map((s) => ({ i: s.id, q: s.quantity }))
    : undefined;

/** Input for buildMetadata — like BookingIntent but with optional contact fields */
type MetadataInput = Pick<BookingIntent, "name" | "email" | "date"> & {
  items: readonly BookingItem[];
} & Partial<
    Pick<
      BookingIntent,
      | "phone"
      | "address"
      | "special_instructions"
      | "dayCount"
      | "listingAnswerIds"
      | "siteTokenIndex"
      | "balanceAttendeeId"
      | "reservationAmount"
      | "modifiers"
      | "thankYouUrl"
      | "allocations"
      | "taxPolicy"
    >
  >;

/**
 * Build checkout session metadata from booking data (items already compact).
 */
export const buildMetadata = (
  intent: MetadataInput,
): Record<string, string> => ({
  _origin: getEffectiveDomain(),
  email: intent.email,
  items: JSON.stringify(intent.items),
  name: intent.name,
  ...optionalFields(intent),
  ...answerIdsField(intent.listingAnswerIds),
  ...entry("site_token_index", intent.siteTokenIndex),
  ...entry(
    "balance_attendee_id",
    intent.balanceAttendeeId ? String(intent.balanceAttendeeId) : null,
  ),
  ...entry("reservation_amount", intent.reservationAmount),
  ...listEntry("modifiers", intent.modifiers),
  ...entry("tax_policy", intent.taxPolicy && JSON.stringify(intent.taxPolicy)),
  ...entry("thank_you_url", intent.thankYouUrl),
  ...listEntry("allocations", intent.allocations),
});

/**
 * Wrap a checkout operation, converting PaymentUserError to { error } and
 * letting unexpected failures propagate. Used by both provider adapters.
 */
export const withCheckoutError = async (
  op: () => Promise<CheckoutSessionResult>,
): Promise<CheckoutSessionResult> => {
  try {
    return await op();
  } catch (err) {
    if (err instanceof PaymentUserError) return { error: err.message };
    throw err;
  }
};

const UNREADABLE_WEBHOOK: WebhookVerifyResult = {
  error: "Invalid JSON payload",
  valid: false,
};

/** Parse a JSON webhook body and map it via `toEvent`, refusing invalid input. */
export const parseWebhookPayload = (
  payload: string,
  errorCode: ErrorCodeType,
  toEvent: (body: unknown) => WebhookEvent | null,
): WebhookVerifyResult => {
  let body: unknown;
  try {
    body = JSON.parse(payload);
  } catch (err) {
    logError({ code: errorCode, detail: `invalid JSON: ${err}` });
    return UNREADABLE_WEBHOOK;
  }
  const listing = toEvent(body);
  if (listing === null) {
    logError({ code: errorCode, detail: "JSON payload is not an event" });
    return UNREADABLE_WEBHOOK;
  }
  return { listing, valid: true };
};
