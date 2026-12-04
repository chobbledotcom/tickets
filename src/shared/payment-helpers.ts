/**
 * Shared helpers for payment provider implementations.
 * Eliminates duplication between stripe.ts/square.ts and their provider adapters.
 */

import * as v from "valibot";
import { signedEdgeFor } from "#booking/signed-metadata.ts";
import { hmacHash } from "#crypto/hashing.ts";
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
import { signPrice } from "#shared/payment-signature.ts";
import type {
  CheckoutIntent,
  CheckoutSessionResult,
  SessionMetadata,
  ValidatedPaymentSession,
  WebhookEvent,
  WebhookVerifyResult,
} from "#shared/payments.ts";
import { parseDateMs } from "#shared/time-constants.ts";
import { stringRecordSchema } from "#shared/validation/stored-json.ts";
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

/** Spread truthy optional contact/date fields into metadata. */
const optionalFields = (
  intent: Partial<
    Pick<ContactInfo, "phone" | "address" | "special_instructions">
  > & { date: string | null; dayCount?: number | undefined },
): Record<string, string> => ({
  ...(intent.phone ? { phone: intent.phone } : {}),
  ...(intent.address ? { address: intent.address } : {}),
  ...(intent.special_instructions
    ? { special_instructions: intent.special_instructions }
    : {}),
  ...(intent.date ? { date: intent.date } : {}),
  ...(intent.dayCount ? { day_count: String(intent.dayCount) } : {}),
});

/** Serialize a per-listing answer map for metadata, or nothing when it is empty. */
const answerIdsField =
  (name: string) =>
  (byListing?: Record<string, unknown>): Record<string, string> =>
    byListing && Object.keys(byListing).length > 0
      ? { [name]: JSON.stringify(byListing) }
      : {};

const listingAnswerIdsField = answerIdsField("answer_ids");
const listingTextAnswerIdsField = answerIdsField("text_answer_ids");

/** Convert single-listing answerIds to the per-listing format used in metadata */
export const singleListingAnswerIds = (
  listingId: number,
  answerIds?: number[],
): Record<string, number[]> | undefined =>
  answerIds?.length ? { [String(listingId)]: answerIds } : undefined;

/** True when `thankYouUrl` fits within the provider's value and entry caps. */
const thankYouUrlFits = (
  thankYouUrl: string | undefined,
  withoutUrl: Record<string, string>,
  caps: { maxValueLength: number; maxEntries?: number | undefined },
): boolean => {
  if (!thankYouUrl || thankYouUrl.length > caps.maxValueLength) return false;
  if (caps.maxEntries === undefined) return true;
  // +1 for the URL's own top-level entry, +1 for the price_proof entry added
  // after signing; both are counted against the *packed* baseline the wire uses.
  const wireEntries = Object.keys(packMetadata(withoutUrl)).length + 1 + 1;
  return wireEntries <= caps.maxEntries;
};

export const buildItemsMetadata = async (
  intent: CheckoutIntent,
  total: number,
  maxValueLength: number,
  maxEntries?: number,
): Promise<Record<string, string>> => {
  // Build the metadata without the optional thank-you URL once; this is also the
  // baseline whose entry count decides whether the URL can be added back below.
  const modifiers = toModifierRefs(intent.modifiers);
  const siteTokenIndex = intent.siteToken
    ? await hmacHash(intent.siteToken)
    : undefined;
  const {
    thankYouUrl: _thankYouUrl,
    modifiers: _modifiers,
    siteToken: _siteToken,
    ...intentRest
  } = intent;
  const withoutUrl = buildMetadata({
    ...intentRest,
    items: toBookingItems(intent),
    taxPolicy: intent.taxPolicy ?? settings.tax,
    ...(modifiers !== undefined ? { modifiers } : {}),
    ...(siteTokenIndex !== undefined ? { siteTokenIndex } : {}),
  });
  const base = thankYouUrlFits(intent.thankYouUrl, withoutUrl, {
    maxEntries,
    maxValueLength,
  })
    ? { ...withoutUrl, thank_you_url: intent.thankYouUrl! }
    : withoutUrl;
  // Sign the logical (unpacked) payload so packing never changes the digest.
  const sig = signPrice(base, total);
  return { ...base, price_proof: `${total}.${sig}` };
};

/** Build, optionally pack, and cap-check signed checkout metadata for `providerType`. */
export const assembleCheckoutMetadata = async (
  providerType: PaymentProviderType,
  intent: CheckoutIntent,
  total: number,
): Promise<Record<string, string>> => {
  const caps: PaymentProviderMeta["metadata"] =
    PAYMENT_PROVIDERS[providerType].metadata;
  const built = await buildItemsMetadata(
    intent,
    total,
    caps.maxValueLength,
    caps.maxEntries,
  );
  return enforceMetadataLimits(
    caps.packs ? packMetadata(built) : built,
    caps.maxValueLength,
    caps.maxEntries,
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
type MetadataInput = Pick<BookingIntent, "name" | "email" | "items" | "date"> &
  Partial<
    Pick<
      BookingIntent,
      | "phone"
      | "address"
      | "special_instructions"
      | "dayCount"
      | "listingAnswerIds"
      | "listingTextAnswerIds"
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
  ...listingAnswerIdsField(intent.listingAnswerIds),
  ...listingTextAnswerIdsField(intent.listingTextAnswerIds),
  ...(intent.siteTokenIndex ? { site_token_index: intent.siteTokenIndex } : {}),
  ...(intent.balanceAttendeeId
    ? { balance_attendee_id: String(intent.balanceAttendeeId) }
    : {}),
  ...(intent.reservationAmount
    ? { reservation_amount: intent.reservationAmount }
    : {}),
  ...(intent.modifiers?.length
    ? { modifiers: JSON.stringify(intent.modifiers) }
    : {}),
  ...(intent.taxPolicy ? { tax_policy: JSON.stringify(intent.taxPolicy) } : {}),
  ...(intent.thankYouUrl ? { thank_you_url: intent.thankYouUrl } : {}),
  ...(intent.allocations?.length
    ? { allocations: JSON.stringify(intent.allocations) }
    : {}),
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

/** Small metadata fields packed into `b` for Square's 10-entry cap. */
const PACKED_KEYS = [
  "phone",
  "date",
  "day_count",
  "reservation_amount",
  "tax_policy",
  "balance_attendee_id",
  "site_token_index",
] as const;

/** The single metadata key the packed small fields are stored under. */
const PACKED_FIELD = "b";

/** Walk PACKED_KEYS, keeping entries that pass `keep`. */
const collectPackedFields = (
  readValue: (key: (typeof PACKED_KEYS)[number]) => unknown,
  keep: (value: unknown) => value is string,
): Record<string, string> => {
  const result: Record<string, string> = {};
  for (const key of PACKED_KEYS) {
    const value = readValue(key);
    if (keep(value)) result[key] = value;
  }
  return result;
};

/** Collapse packable small fields into one JSON `b` entry when any are present. */
export const packMetadata = (
  metadata: Record<string, string>,
): Record<string, string> => {
  const rest: Record<string, string> = { ...metadata };
  const packed = collectPackedFields(
    (key) => rest[key],
    (value): value is string => Boolean(value),
  );
  for (const key of PACKED_KEYS) delete rest[key];
  return Object.keys(packed).length > 0
    ? { ...rest, [PACKED_FIELD]: JSON.stringify(packed) }
    : rest;
};

/** Parse packed small fields from `b`, returning empty on malformed input. */
const parsePackedFields = (raw: string): Partial<Record<string, string>> => {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const source = parsed as Record<string, unknown>;
    return collectPackedFields(
      (key) => source[key],
      (value): value is string => typeof value === "string",
    );
  } catch {
    return {};
  }
};

/** Enforce provider per-value and total-entry caps on outgoing metadata. */
export const enforceMetadataLimits = (
  metadata: Record<string, string>,
  maxValueLength: number,
  maxEntries?: number,
): Record<string, string> => {
  const items = metadata.items;
  if (items && items.length > maxValueLength) {
    throw new PaymentUserError(
      "Too many listings selected for a single checkout. Please book in smaller batches.",
    );
  }

  const OPTION_REF_FIELDS = [
    "answer_ids",
    "text_answer_ids",
    "modifiers",
    "allocations",
  ] as const;
  const oversizedOptionRef = OPTION_REF_FIELDS.some(
    (field) => (metadata[field]?.length ?? 0) > maxValueLength,
  );
  if (
    oversizedOptionRef ||
    (maxEntries !== undefined && Object.keys(metadata).length > maxEntries)
  ) {
    throw new PaymentUserError(
      "Too many options selected for a single checkout. Please book in smaller batches.",
    );
  }

  const packed = metadata[PACKED_FIELD];
  if (packed && packed.length > maxValueLength) {
    throw new PaymentUserError(
      "Too much booking detail for a single checkout. Please book in smaller batches.",
    );
  }

  return metadata;
};

/**
 * Validate that every metadata value is text and required fields are present.
 */
export const hasRequiredSessionMetadata = (
  metadata: Record<string, string | undefined> | null | undefined,
): metadata is SessionMetadata => {
  if (!v.is(stringRecordSchema, metadata)) return false;
  return !!metadata.name && !!metadata.items;
};

/** Unpack `b` and normalize validated session metadata (absent fields become ""). */
export const extractSessionMetadata = (
  metadata: SessionMetadata,
): ValidatedPaymentSession["metadata"] => {
  const raw = (metadata as { [PACKED_FIELD]?: string })[PACKED_FIELD];
  const packed = raw ? parsePackedFields(raw) : {};
  const get = (key: keyof SessionMetadata): string =>
    packed[key] || metadata[key] || "";
  return {
    _origin: get("_origin"),
    address: get("address"),
    allocations: get("allocations"),
    answer_ids: get("answer_ids"),
    balance_attendee_id: get("balance_attendee_id"),
    date: get("date"),
    day_count: get("day_count"),
    email: get("email"),
    items: get("items"),
    modifiers: get("modifiers"),
    name: metadata.name,
    phone: get("phone"),
    price_proof: get("price_proof"),
    reservation_amount: get("reservation_amount"),
    site_token_index: get("site_token_index"),
    special_instructions: get("special_instructions"),
    tax_policy: get("tax_policy"),
    text_answer_ids: get("text_answer_ids"),
    thank_you_url: get("thank_you_url"),
  };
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
