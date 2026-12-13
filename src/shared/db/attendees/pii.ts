/**
 * PII blob encoding, encryption, and decryption for attendees.
 *
 * PII (name, email, phone, payment ID) is encrypted at rest using hybrid encryption:
 * - Encryption uses the public key (no authentication needed)
 * - Decryption requires the private key (only available to authenticated sessions)
 */

import * as v from "valibot";
import { hmacHash } from "#crypto/hashing.ts";
import {
  decryptWithOwnerKey,
  encryptWithOwnerKey,
  type HybridDecryptOptions,
} from "#crypto/hybrid.ts";
import type { OwnerKeyEncrypted } from "#crypto/sealed.ts";
import { generateTicketToken } from "#crypto/utils.ts";
import type {
  AttendeePii,
  EncryptedAttendeeData,
  EncryptInput,
} from "#db/attendee-types.ts";
import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import type { DayRange } from "#db/capacity.ts";
import { countRows, queryAll, queryOne } from "#db/client.ts";
import { readForIds } from "#db/rows-for-ids.ts";
import { settingsRead } from "#db/settings/read.ts";
import { type SqlStatement, sql, sqlList, sqlLiteral } from "#db/sql.ts";
import { iterateUntilAsync } from "#fp";
import { CRYPTO_CONCURRENCY, mapConcurrent } from "#shared/concurrency.ts";
import {
  CONTACT_INFO_FIELDS,
  CONTACT_INFO_KEYS,
  type ContactInfoKey,
  contactInfoFrom,
  pickContactInfo,
} from "#shared/contact-info.ts";
import { nowIso } from "#shared/now.ts";
import { requireValue } from "#shared/required-value.ts";
import { defineStoredJson } from "#shared/validation/stored-json.ts";

/** Current PII blob schema version */
export const PII_BLOB_VERSION = 1;

type ContactBlobKey = (typeof CONTACT_INFO_FIELDS)[ContactInfoKey]["blob"];

/** One value for each contact field, under its short blob key. Short keys
 *  keep the encrypted payload small. */
const byBlobKey = <T>(
  read: (key: ContactInfoKey) => T,
): Record<ContactBlobKey, T> =>
  Object.fromEntries(
    CONTACT_INFO_KEYS.map((key) => [CONTACT_INFO_FIELDS[key].blob, read(key)]),
  ) as Record<ContactBlobKey, T>;

const PiiBlobSchema = v.strictObject({
  ...byBlobKey(() => v.string()),
  la: v.optional(v.string()),
  lo: v.optional(v.string()),
  pi: v.string(),
  t: v.string(),
  v: v.optional(v.literal(PII_BLOB_VERSION), PII_BLOB_VERSION),
});
type PiiBlob = v.InferOutput<typeof PiiBlobSchema>;
const piiBlobJson = defineStoredJson(PiiBlobSchema);

/** Build a PII blob JSON from contact fields. An unpinned latitude/longitude
 * ("") is left out of the JSON so blobs without a pin stay as small as before. */
export const buildPiiBlob = (info: AttendeePii): string =>
  piiBlobJson.write(
    {
      ...byBlobKey((key) => info[key]),
      la: info.lat || undefined,
      lo: info.lng || undefined,
      pi: info.payment_id,
      t: info.ticket_token,
      v: PII_BLOB_VERSION,
    },
    "attendees.pii_blob",
  );

/** Parse a PII blob JSON into contact fields (defaults v to 1 when unversioned). */
export const parsePiiBlob = (json: string): PiiBlob =>
  piiBlobJson.read(json, "attendees.pii_blob");

/** Encrypt a PII blob JSON string with the public key */
export const encryptPiiBlob = (
  blobJson: string,
  publicKeyJwk: string,
): Promise<OwnerKeyEncrypted> => encryptWithOwnerKey(blobJson, publicKeyJwk);

type DecryptPiiBlobOptions = HybridDecryptOptions & {
  /** Include `payment_id` from the blob. Defaults to `false`, unlike
   * `decryptAttendeeFields` and `decryptAttendees`. */
  paidListing?: boolean;
};

/** Decrypt a PII blob and extract contact fields. Omits `payment_id` (`""`)
 * unless `{ paidListing: true }` is set. */
export const decryptPiiBlob = async (
  encrypted: OwnerKeyEncrypted,
  privateKey: CryptoKey,
  options?: DecryptPiiBlobOptions,
): Promise<AttendeePii> => {
  const json = await decryptWithOwnerKey(encrypted, privateKey, options);
  const blob = parsePiiBlob(json);
  return {
    ...contactInfoFrom((key) => blob[CONTACT_INFO_FIELDS[key].blob]),
    lat: blob.la ?? "",
    lng: blob.lo ?? "",
    payment_id: options?.paidListing ? blob.pi : "",
    ticket_token: blob.t,
  };
};

/** Raw attendee columns read and coerced during decryption. `price_paid` and
 * `refunded` are optional because field-selected reads can omit them (see
 * {@link file://./select.ts}). Decryption omits absent columns instead of
 * coercing them to `"undefined"` or `false`. */
export type RawAttendeeRow = {
  pii_blob: OwnerKeyEncrypted | "";
  checked_in: number | boolean;
  split_logistics_agents: number | boolean;
  price_paid?: number | string;
  refunded?: number | boolean;
};

/** A decrypted attendee row with PII overlaid and counts, booleans, and price
 * coerced. It preserves only the optional money fields that the read selected.
 * `DecryptedAttendeeRow<Attendee>` is the full `Attendee`.
 *
 * @unread-fields schema-driven: Conditional type preserves each selected money column. */
export type DecryptedAttendeeRow<R extends RawAttendeeRow> = Omit<
  R,
  keyof AttendeePii | "checked_in" | "split_logistics_agents"
> &
  AttendeePii & {
    checked_in: number;
    split_logistics_agents: boolean;
  } & (R extends { price_paid: number | string }
    ? { price_paid: string }
    : unknown) &
  (R extends { refunded: number | boolean } ? { refunded: boolean } : unknown);

/**
 * Decrypt attendee fields from the PII blob.
 * Requires migration to be complete (admin is gated behind migration).
 * When paidListing is false, payment_id and refunded are skipped.
 *
 * `price_paid` and `refunded` are coerced only when selected. A table read
 * that skipped their subqueries carries neither column. Coercing `undefined`
 * with `String` or `Boolean` produces a bogus value.
 */
export const decryptAttendeeFields = async <R extends RawAttendeeRow>(
  row: R,
  privateKey: CryptoKey,
  paidListing = true,
): Promise<DecryptedAttendeeRow<R>> => {
  // Rows here come from the database, where pii_blob is owner-key ciphertext.
  // The "" sentinel exists only on just-created in-memory echoes, which are
  // never decrypted.
  const pii = await decryptPiiBlob(
    row.pii_blob as OwnerKeyEncrypted,
    privateKey,
    { paidListing },
  );
  return {
    ...row,
    ...pii,
    checked_in: Number(row.checked_in),
    ...("price_paid" in row ? { price_paid: String(row.price_paid) } : {}),
    ...("refunded" in row
      ? { refunded: paidListing ? Boolean(row.refunded) : false }
      : {}),
    split_logistics_agents: Boolean(row.split_logistics_agents),
  } as DecryptedAttendeeRow<R>;
};

/** Encrypt attendee fields into a PII blob. */
export const encryptAttendeeFields = async (
  input: EncryptInput,
  ticketToken = generateTicketToken(),
): Promise<EncryptedAttendeeData> => {
  // Bookings never carry a pinned location — lat/lng are admin-side only.
  const piiJson = buildPiiBlob({
    ...pickContactInfo(input),
    lat: "",
    lng: "",
    payment_id: input.paymentId,
    ticket_token: ticketToken,
  });

  const [ticketTokenIndex, encryptedPiiBlob] = await Promise.all([
    hmacHash(ticketToken),
    encryptPiiBlob(piiJson, settingsRead.publicKey),
  ]);

  return {
    created: input.created ?? nowIso(),
    encryptedPiiBlob,
    piiPaymentSessionId: input.paymentId === "" ? "" : null,
    ticketToken,
    ticketTokenIndex,
  };
};

/**
 * Decrypt a list of raw attendees (all fields).
 * Used when attendees are fetched via batch query.
 */
export const decryptAttendees = <R extends RawAttendeeRow>(
  rows: R[],
  privateKey: CryptoKey,
  paidListing = true,
): Promise<DecryptedAttendeeRow<R>[]> =>
  mapConcurrent(CRYPTO_CONCURRENCY, (row: R) =>
    decryptAttendeeFields(row, privateKey, paidListing),
  )(rows);

/**
 * Decrypt a single raw attendee, handling null input.
 * Used when attendee is fetched via batch query.
 */
export const decryptAttendeeOrNull = <R extends RawAttendeeRow>(
  row: R | null,
  privateKey: CryptoKey,
): Promise<DecryptedAttendeeRow<R> | null> =>
  row ? decryptAttendeeFields(row, privateKey) : Promise.resolve(null);

/** Keeps only attendees with at least one real (quantity > 0) booking line. A
 * no-quantity placeholder (interested or cancelled) has no valid ticket URL
 * and is excluded from email audiences. Shared by every pii_blob read. */
const HAS_REAL_LINE = sql`EXISTS (
       SELECT 1 FROM listing_attendees
       WHERE attendee_id = attendees.id AND quantity > 0
     )`;

const selectAudiencePiiBlobs = async (
  extraWhere: SqlStatement,
): Promise<OwnerKeyEncrypted[]> => {
  const rows = await queryAll<{ pii_blob: OwnerKeyEncrypted }>(
    sql`SELECT pii_blob FROM attendees
     WHERE kind = ${sqlLiteral(ATTENDEE_KIND)} AND ${extraWhere}`,
  );
  return rows.map((r) => r.pii_blob);
};

const countAudienceAttendees = (extraWhere: SqlStatement): Promise<number> =>
  countRows(
    "attendees",
    sql`kind = ${sqlLiteral(ATTENDEE_KIND)} AND ${extraWhere}`,
  );

const hasRealLineOnListings = (listingIds: number[]): SqlStatement =>
  sql`id IN (
       SELECT DISTINCT attendee_id FROM listing_attendees
       WHERE listing_id IN (${sqlList(listingIds)}) AND quantity > 0
     )`;

const hasRealLineOnListingDay = (
  listingId: number,
  day: DayRange,
): SqlStatement =>
  sql`id IN (
       SELECT DISTINCT listingAttendee.attendee_id
       FROM listing_attendees AS listingAttendee
       WHERE listingAttendee.listing_id = ${listingId} AND listingAttendee.quantity > 0
         AND listingAttendee.start_at < ${day.endAt} AND listingAttendee.end_at > ${day.startAt}
     )`;

const EMAIL_CHECK_PAGE_SIZE = 100;

/** Scan keyset-paged blobs and stop at the first non-blank email address. */
const hasEmailInAudience = (
  extraWhere: SqlStatement,
  privateKey: CryptoKey,
  pageSize: number = EMAIL_CHECK_PAGE_SIZE,
): Promise<boolean> =>
  iterateUntilAsync(0, async (afterId) => {
    const rows = await queryAll<{ id: number; pii_blob: OwnerKeyEncrypted }>(
      sql`SELECT id, pii_blob FROM attendees
       WHERE kind = ${sqlLiteral(ATTENDEE_KIND)} AND id > ${afterId} AND ${extraWhere}
       ORDER BY id ASC
       LIMIT ${pageSize}`,
    );
    for (const row of rows) {
      const pii = await decryptPiiBlob(row.pii_blob, privateKey, {
        cache: false,
      });
      if (pii.email.trim() !== "") return { done: true, value: true };
    }
    if (rows.length < pageSize) return { done: true, value: false };
    const last = requireValue(
      rows.at(-1),
      "Full audience page had no last row",
    );
    return { done: false, next: last.id };
  });

/**
 * Get every attendee's encrypted PII blob (one row per attendee).
 * Used to resolve bulk-email recipient lists, where only the email inside each
 * blob is needed. De-duplication of addresses happens after decryption.
 */
export const getAllAttendeePiiBlobs = (): Promise<OwnerKeyEncrypted[]> =>
  selectAudiencePiiBlobs(HAS_REAL_LINE);

/** Count every attendee with at least one real booking line. */
export const countAllAttendees = (): Promise<number> =>
  countAudienceAttendees(HAS_REAL_LINE);

/**
 * Get the encrypted PII blobs for attendees booked onto any of the given
 * listings (one row per attendee, even if booked onto several of them).
 * Returns an empty array when no listing IDs are supplied.
 */
export const getAttendeePiiBlobsForListings = (
  listingIds: number[],
): Promise<OwnerKeyEncrypted[]> =>
  // quantity > 0: only attendees with a real line on these listings. A
  // no-quantity sentinel line does not make someone an attendee of the listing.
  readForIds(listingIds, () =>
    selectAudiencePiiBlobs(hasRealLineOnListings(listingIds)),
  );

/** Count distinct attendees with a real booking line on any of the given listings. */
export const countAttendeesForListings = (
  listingIds: number[],
): Promise<number> =>
  listingIds.length === 0
    ? Promise.resolve(0)
    : countAudienceAttendees(hasRealLineOnListings(listingIds));

const emailCheckFor =
  <Scope>(whereOf: (scope: Scope) => SqlStatement) =>
  (
    scope: Scope,
    privateKey: CryptoKey,
    pageSize: number = EMAIL_CHECK_PAGE_SIZE,
  ): Promise<boolean> =>
    hasEmailInAudience(whereOf(scope), privateKey, pageSize);

/** True when at least one attendee on the listing has an email address. */
export const hasListingRecipientEmail = emailCheckFor((listingId: number) =>
  hasRealLineOnListings([listingId]),
);

/**
 * Get the encrypted PII blobs for attendees whose booking on one listing covers
 * a given day. A multi-day booking covers every day in its range. A Friday to
 * Sunday stay matches Saturday as well as Friday.
 * Uses the same half-open overlap predicate as the capacity checks, so the
 * people a day's message reaches are the people that day counts.
 */
export const getAttendeePiiBlobsForListingDay = (
  listingId: number,
  day: DayRange,
): Promise<OwnerKeyEncrypted[]> =>
  selectAudiencePiiBlobs(hasRealLineOnListingDay(listingId, day));

/** Count attendees whose booking on one listing covers a given day. */
export const countAttendeesForListingDay = (
  listingId: number,
  day: DayRange,
): Promise<number> =>
  countAudienceAttendees(hasRealLineOnListingDay(listingId, day));

/** True when at least one attendee booked for the day has an email address. */
export const hasListingDayRecipientEmail = emailCheckFor(
  ({ day, listingId }: { day: DayRange; listingId: number }) =>
    hasRealLineOnListingDay(listingId, day),
);

/**
 * Get the encrypted PII blob for the attendee identified by a plaintext ticket
 * token. Used to resolve a single-attendee bulk-email recipient. Ticket tokens
 * are unique, so this matches at most one attendee. Returns null when unmatched
 * so stale or unknown tokens resolve to no recipient instead of failing.
 */
export const getAttendeePiiBlobForToken = async (
  token: string,
): Promise<OwnerKeyEncrypted | null> => {
  const tokenIndex = await hmacHash(token);
  // Apply the real-line guard. A no-quantity-only attendee has no valid ticket
  // URL, so single-attendee bulk email resolves to no recipient. Any one-off
  // transactional mail belongs on a separate path.
  const row = await queryOne<{ pii_blob: OwnerKeyEncrypted }>(
    sql`SELECT pii_blob FROM attendees
     WHERE ticket_token_index = ${tokenIndex}
       AND kind = ${sqlLiteral(ATTENDEE_KIND)}
       AND EXISTS (
         SELECT 1 FROM listing_attendees
         WHERE attendee_id = attendees.id AND quantity > 0
       )
     LIMIT 1`,
  );
  return row ? row.pii_blob : null;
};
