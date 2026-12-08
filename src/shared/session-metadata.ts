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
import { parseJsonOrNull } from "#shared/read-json.ts";
import { stringRecordSchema } from "#shared/validation/stored-json.ts";
import { isRecord } from "#types";

type SessionField = keyof SessionMetadata;

/** Rules for one field of {@link SessionMetadata}. `optional` must match
 * whether the type permits `undefined`, so a new or changed field on
 * `SessionMetadata` fails typecheck until this table names it. */
type SessionFieldSpec<Key extends SessionField = SessionField> = {
  readonly optional: undefined extends SessionMetadata[Key] ? true : false;
  readonly packed: boolean;
  readonly receipt: boolean;
  readonly signed: boolean;
};

type SessionFieldTable = {
  readonly [Key in SessionField]: SessionFieldSpec<Key>;
};

/** Total field table for {@link SessionMetadata}. Every field list derives
 * from this one record. */
/* jscpd:ignore-start -- static data, not code */
const SESSION_FIELDS: SessionFieldTable = {
  _origin: { optional: false, packed: false, receipt: true, signed: false },
  _receipt: { optional: true, packed: false, receipt: false, signed: true },
  address: { optional: false, packed: false, receipt: false, signed: true },
  allocations: { optional: false, packed: false, receipt: true, signed: true },
  answer_ids: { optional: false, packed: false, receipt: false, signed: true },
  balance_attendee_id: {
    optional: false,
    packed: true,
    receipt: true,
    signed: true,
  },
  bundle: { optional: false, packed: false, receipt: false, signed: true },
  checkout_text_answers: {
    optional: true,
    packed: false,
    receipt: false,
    signed: true,
  },
  date: { optional: false, packed: true, receipt: false, signed: true },
  day_count: { optional: false, packed: true, receipt: false, signed: true },
  email: { optional: false, packed: false, receipt: false, signed: true },
  items: { optional: false, packed: false, receipt: true, signed: true },
  listing: { optional: false, packed: false, receipt: false, signed: true },
  modifiers: { optional: false, packed: false, receipt: false, signed: true },
  name: { optional: false, packed: false, receipt: false, signed: true },
  phone: { optional: false, packed: true, receipt: false, signed: true },
  price_proof: {
    optional: false,
    packed: false,
    receipt: false,
    signed: false,
  },
  reservation_amount: {
    optional: false,
    packed: true,
    receipt: false,
    signed: true,
  },
  site_token_index: {
    optional: false,
    packed: true,
    receipt: false,
    signed: true,
  },
  special_instructions: {
    optional: false,
    packed: false,
    receipt: false,
    signed: true,
  },
  tax_policy: { optional: false, packed: true, receipt: false, signed: true },
  text_answer_ids: {
    optional: false,
    packed: false,
    receipt: false,
    signed: true,
  },
  thank_you_url: {
    optional: false,
    packed: false,
    receipt: true,
    signed: true,
  },
};
/* jscpd:ignore-end */

const SESSION_FIELD_ENTRIES = Object.entries(SESSION_FIELDS) as readonly [
  SessionField,
  SessionFieldSpec,
][];

/** Every logical metadata field whose entry in {@link SESSION_FIELDS} matches. */
export const sessionFieldsWhere = (
  keep: (spec: SessionFieldSpec) => boolean,
): readonly SessionField[] =>
  SESSION_FIELD_ENTRIES.filter(([, spec]) => keep(spec)).map(
    ([field]) => field,
  );

/** Every logical metadata field name. */
const METADATA_FIELDS = sessionFieldsWhere(() => true);

/** The small fields that a Square checkout can carry packed into one `b`
 * entry. The webhook reads them back to the top level. */
const PACKED_KEYS = sessionFieldsWhere((spec) => spec.packed);

/** The fields that a settled order receipt keeps. Every field that names the
 * buyer, holds what they wrote or picked, or proves the price goes. */
const RECEIPT_FIELDS: ReadonlySet<string> = new Set(
  sessionFieldsWhere((spec) => spec.receipt),
);

/** The single metadata key the packed small fields are stored under. */
export const PACKED_FIELD = "b";

/** One packed field as an entry, or no entry when its value is not text. */
const textEntry = (key: string, value: unknown): [string, string][] =>
  typeof value === "string" ? [[key, value]] : [];

/** The packed fields that a `b` entry holds. Only text values count. */
const collectPackedFields = (
  readValue: (key: SessionField) => unknown,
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
  const parsed = parseJsonOrNull(raw);
  if (!isRecord(parsed)) return {};
  return collectPackedFields((key) => parsed[key]);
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

/** One extracted logical metadata entry, or none for an absent optional field. */
const extractedEntry = (
  key: SessionField,
  packed: Partial<Record<string, string>>,
  metadata: Readonly<Partial<Record<string, string>>>,
): [string, string][] => {
  const value = packed[key] || metadata[key];
  if (!SESSION_FIELDS[key].optional) return [[key, value ?? ""]];
  return value === undefined ? [] : [[key, value]];
};

/**
 * Turn provider metadata into the one shape that the app and the price check
 * read. The small fields packed into `b` move back to the top level first. A
 * required field that the checkout left out, or that a malformed `b` lost,
 * reads as "". An absent optional field stays omitted.
 */
export const extractSessionMetadata = (
  metadata: Readonly<Partial<Record<string, string>>>,
): ValidatedPaymentSession["metadata"] => {
  const raw = metadata[PACKED_FIELD];
  const packed = raw ? parsePackedFields(raw) : {};
  return Object.fromEntries(
    METADATA_FIELDS.flatMap((key) => extractedEntry(key, packed, metadata)),
  ) as SessionMetadata;
};

type CheckoutRecord = Readonly<Record<string, string>>;

/** The field that marks a record as a receipt. An order never holds it. */
const RECEIPT_MARK = "_receipt";

/** The receipt of a settled order. It holds the fields of the order that a
 * receipt keeps, and the mark that tells it from an order. */
export const receiptRecord = (
  record: CheckoutRecord,
): Record<string, string> => ({
  [RECEIPT_MARK]: "1",
  ...Object.fromEntries(
    Object.entries(record).filter(([field]) => RECEIPT_FIELDS.has(field)),
  ),
});

/** Whether a sealed record is a receipt. A receipt has no buyer in it, so it
 * can serve a replay of a settled session and can never book anyone. */
export const isReceiptRecord = (
  record: Pick<SessionMetadata, "_receipt">,
): boolean => record._receipt === "1";
