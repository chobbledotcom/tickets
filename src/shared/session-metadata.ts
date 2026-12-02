// effects: pure
/**
 * The logical metadata of a checkout session, read from what the provider
 * hands back. This is the boundary where the wire format becomes the shape
 * that the price signature and the order reader use.
 */

import * as v from "valibot";
import type {
  SessionMetadata,
  ValidatedPaymentSession,
} from "#shared/payments.ts";
import { stringRecordSchema } from "#shared/validation/stored-json.ts";

/** The small fields that a Square checkout can carry packed into one `b`
 * entry. The webhook reads them back to the top level. */
const PACKED_KEYS = [
  "phone",
  "date",
  "day_count",
  "reservation_amount",
  "tax_policy",
  "balance_attendee_id",
  "site_token_index",
] as const;

/* jscpd:ignore-start -- static data, not code */
/** Every field of the logical metadata, by its name. */
const METADATA_FIELDS = [
  "_origin",
  "address",
  "allocations",
  "answer_ids",
  "balance_attendee_id",
  "bundle",
  "date",
  "day_count",
  "email",
  "items",
  "listing",
  "modifiers",
  "name",
  "phone",
  "price_proof",
  "reservation_amount",
  "site_token_index",
  "special_instructions",
  "tax_policy",
  "text_answer_ids",
  "thank_you_url",
] as const satisfies readonly (keyof SessionMetadata)[];
/* jscpd:ignore-end */

type MetadataField = (typeof METADATA_FIELDS)[number];

/** The single metadata key the packed small fields are stored under. */
const PACKED_FIELD = "b";

/** One packed field as an entry, or no entry when its value is not text. */
const textEntry = (key: string, value: unknown): [string, string][] =>
  typeof value === "string" ? [[key, value]] : [];

/** The packed fields that a `b` entry holds. Only text values count. */
const collectPackedFields = (
  readValue: (key: (typeof PACKED_KEYS)[number]) => unknown,
): Record<string, string> =>
  Object.fromEntries(
    PACKED_KEYS.flatMap((key) => textEntry(key, readValue(key))),
  );

/**
 * Read the packed small fields back from a `b` JSON blob.
 *
 * A malformed blob, a non-object, or a field that is not text reads as no
 * packed data. The webhook then checks the price signature, which refuses
 * the order, so a corrupt `b` does not stop the handler first.
 */
const parsePackedFields = (raw: string): Partial<Record<string, string>> => {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const source = parsed as Record<string, unknown>;
    return collectPackedFields((key) => source[key]);
  } catch {
    return {};
  }
};

/**
 * Validate that every metadata value is text and required fields are present.
 */
export const hasRequiredSessionMetadata = (
  metadata: Record<string, string | undefined> | null | undefined,
): metadata is SessionMetadata => {
  if (!v.is(stringRecordSchema, metadata)) return false;
  return !!metadata.bundle || (!!metadata.name && !!metadata.items);
};

/**
 * Turn provider metadata into the one shape that the app and the price check
 * read. The small fields packed into `b` move back to the top level first. A
 * field that the checkout left out, or that a malformed `b` lost, reads as "".
 */
export const extractSessionMetadata = (
  metadata: Readonly<Partial<Record<string, string>>>,
): ValidatedPaymentSession["metadata"] => {
  const raw = metadata[PACKED_FIELD];
  const packed = raw ? parsePackedFields(raw) : {};
  const fields = Object.fromEntries(
    METADATA_FIELDS.map((key) => [key, packed[key] || metadata[key] || ""]),
  ) as Record<MetadataField, string>;
  const receipt = metadata._receipt;
  const text = metadata.checkout_text_answers;
  return {
    ...fields,
    ...(receipt === undefined ? {} : { _receipt: receipt }),
    ...(text === undefined ? {} : { checkout_text_answers: text }),
  };
};

type CheckoutRecord = Readonly<Record<string, string>>;

/** Keep the order facts but remove the buyer's text answers. */
export const withoutCheckoutText = (
  record: CheckoutRecord,
): Record<string, string> | null => {
  if (record.checkout_text_answers === undefined) return null;
  const { checkout_text_answers: _text, ...remaining } = record;
  return remaining;
};

/** Whether the receipt of a settled order keeps each order field. It keeps
 * what a replay or the buyer's return page reads. Every field that names the
 * buyer, holds what they wrote or picked, or proves the price goes. */
/* jscpd:ignore-start -- static data, not code */
const RECEIPT_KEEPS: Record<keyof SessionMetadata, boolean> = {
  _origin: true,
  _receipt: false,
  address: false,
  allocations: true,
  answer_ids: false,
  balance_attendee_id: true,
  bundle: false,
  checkout_text_answers: false,
  date: false,
  day_count: false,
  email: false,
  items: true,
  listing: false,
  modifiers: false,
  name: false,
  phone: false,
  price_proof: false,
  reservation_amount: false,
  site_token_index: false,
  special_instructions: false,
  tax_policy: false,
  text_answer_ids: false,
  thank_you_url: true,
};
/* jscpd:ignore-end */

const RECEIPT_FIELDS: readonly string[] = Object.entries(RECEIPT_KEEPS)
  .filter(([, keeps]) => keeps)
  .map(([field]) => field);

/** The field that marks a record as a receipt. An order never holds it. */
const RECEIPT_MARK = "_receipt";

/** The receipt of a settled order. It holds the fields of the order that a
 * receipt keeps, and the mark that tells it from an order. */
export const receiptRecord = (
  record: CheckoutRecord,
): Record<string, string> => ({
  ...Object.fromEntries(
    Object.entries(record).filter(([field]) => RECEIPT_FIELDS.includes(field)),
  ),
  [RECEIPT_MARK]: "1",
});

/** Whether a sealed record is a receipt. A receipt has no buyer in it, so it
 * can serve a replay of a settled session and can never book anyone. */
export const isReceiptRecord = (
  record: Pick<SessionMetadata, "_receipt">,
): boolean => record._receipt === "1";
