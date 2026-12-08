/**
 * Per-contact marketing preferences, visit history and contact history.
 *
 * One row represents one contact identity, keyed by an irreversible HMAC blind
 * index rather than the email address or phone number itself. Email hashes keep
 * the legacy email_preferences input shape so existing opt-out hashes still
 * match after migration; SMS hashes are channel-namespaced before hashing.
 */

import * as v from "valibot";
import { hmacHash } from "#crypto/hashing.ts";
import { decryptWithOwnerKey, encryptWithOwnerKey } from "#crypto/hybrid.ts";
import type { OwnerKeyEncrypted } from "#crypto/sealed.ts";
import { execute, executeBatch, queryAll, queryOne } from "#db/client.ts";
import { queryColumnSet } from "#db/query.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { type RowsStatement, type SqlStatement, typedSql } from "#db/sql.ts";
import { deleteFrom, insertInto, update } from "#db/write.ts";
import { mapFields } from "#fp";
import { nowIso, nowMs } from "#shared/now.ts";
import { normalizePhone } from "#shared/phone.ts";
import { guardFor } from "#shared/validation/guard.ts";
import { integerAtLeast } from "#shared/validation/number.ts";
import { defineStoredJson } from "#shared/validation/stored-json.ts";
import { OptionalStringSchema } from "#shared/validation/string.ts";

export const ContactChannelSchema = v.picklist(["email", "sms"]);
export type ContactChannel = v.InferOutput<typeof ContactChannelSchema>;

/** Type guard: narrows an arbitrary string to a {@link ContactChannel}. */
export const isContactChannel = guardFor(ContactChannelSchema);

const normalizeFor = (channel: ContactChannel, id: string): string =>
  channel === "email"
    ? id.trim().toLowerCase()
    : normalizePhone(id, settingsRead.phonePrefix.replace(/^\+/, ""));

export const contactHash = (
  channel: ContactChannel,
  id: string,
): Promise<string> =>
  channel === "email"
    ? hmacHash(normalizeFor(channel, id))
    : hmacHash(`${channel}:${normalizeFor(channel, id)}`);

/** The contact hash for one channel: normalize and digest the id. */
const contactHashFor =
  (channel: ContactChannel) =>
  (id: string): Promise<string> =>
    contactHash(channel, id);

export const hashEmail = contactHashFor("email");

export const hashPhone = contactHashFor("sms");

/**
 * The contact hash is standard base64, so it can contain `+`, `/` and `=` —
 * characters that break a URL path segment (a `/` splits the path, and CDNs/
 * proxies routinely mangle `%2F`). `base64ToBase64Url` writes the safe form a
 * `/admin/history/:hmac` path carries; this reads it back.
 */
export const fromContactHashParam = (param: string): string => {
  const base64 = param.replaceAll("-", "+").replaceAll("_", "/");
  return base64 + "=".repeat((4 - (base64.length % 4)) % 4);
};

const run = async (statement: SqlStatement): Promise<void> => {
  await execute(statement);
};

/** The stored row of one contact. */
export const preferenceOf = (hash: string) =>
  from(tables.contact_preferences).where({ contactHash: hash });

export const isHashUnsubscribed = async (hash: string): Promise<boolean> => {
  const row = await queryOne<{ unsubscribed: number }>(
    preferenceOf(hash).pick("unsubscribed"),
  );
  return row?.unsubscribed === 1;
};

export const unsubscribeHash = (hash: string): Promise<void> =>
  run(
    insertInto(
      tables.contact_preferences,
      { contactHash: hash, lastActivity: nowMs(), unsubscribed: 1 },
      {
        onConflict: {
          on: ["contactHash"],
          set: () => ({ unsubscribed: 1 }),
          take: ["lastActivity"],
        },
      },
    ),
  );

export const resubscribeHash = (hash: string): Promise<void> =>
  run(
    update(tables.contact_preferences, {
      lastActivity: nowMs(),
      unsubscribed: 0,
    }).where({ contactHash: hash }),
  );

export const getUnsubscribedHashSet = (): Promise<Set<string>> =>
  queryColumnSet(
    from(tables.contact_preferences)
      .where({ unsubscribed: 1 })
      .pick("contactHash"),
    "contactHash",
  );

export const getVisits = async (hash: string): Promise<number> => {
  const row = await queryOne<{ visits: number }>(
    preferenceOf(hash).pick("visits"),
  );
  return row?.visits ?? 0;
};

/** Delete a contact's record (GDPR erasure). Returns how many rows were
 * removed: 1 when a record existed for the hash, 0 when none did — letting
 * callers report "erased" versus "nothing on file" without a prior lookup. */
export const forgetContact = async (hash: string): Promise<number> => {
  const result = await execute(
    deleteFrom(tables.contact_preferences).where({ contactHash: hash }),
  );
  return result.rowsAffected;
};

/** Owner-encrypted outreach stats held in the stats_blob (needs the owner key
 * to read or write). Booking counts are deliberately NOT here — they live in
 * plaintext columns so the keyless public checkout/webhook paths can maintain
 * them without the owner private key. */
export type ContactStats = {
  /** Messages the customer received from the site. */
  contactCount: number;
  lastContact: string;
  lastSubject: string;
  adminNotes: string;
  /** Messages the customer sent to the site. */
  sentCount: number;
};

/** A contact's full operator-facing record: the encrypted outreach stats plus
 * the plaintext per-source counters. Backs both the read-only attendee panel
 * and the editable /admin/history/:hmac page. */
export type ContactRecord = ContactStats & {
  visits: number;
  publicBookingCount: number;
  adminBookingCount: number;
};

const StatsBlobSchema = v.strictObject({
  c: v.optional(integerAtLeast(0)),
  n: OptionalStringSchema,
  s: OptionalStringSchema,
  sc: v.optional(integerAtLeast(0)),
  t: OptionalStringSchema,
});
type StatsBlob = v.InferOutput<typeof StatsBlobSchema>;
const statsJson = defineStoredJson(StatsBlobSchema);

const EMPTY_STATS: ContactStats = {
  adminNotes: "",
  contactCount: 0,
  lastContact: "",
  lastSubject: "",
  sentCount: 0,
};

const parseStats = async (
  blob: OwnerKeyEncrypted | "",
  privateKey: CryptoKey,
): Promise<ContactStats> => {
  if (!blob) return EMPTY_STATS;
  const { c, n, s, sc, t } = statsJson.read(
    await decryptWithOwnerKey(blob, privateKey),
    "contact_preferences.stats_blob",
  );
  return {
    adminNotes: n ?? "",
    contactCount: c ?? 0,
    lastContact: t ?? "",
    lastSubject: s ?? "",
    sentCount: sc ?? 0,
  };
};

const loadStatsBlobs = async (
  hashes: string[],
): Promise<Map<string, OwnerKeyEncrypted | "">> => {
  const rows = await queryAll(
    from(tables.contact_preferences)
      .where({ contactHash: hashes })
      .pick("contactHash", "statsBlob"),
  );
  return new Map(rows.map((r) => [r.contactHash, r.statsBlob]));
};

type CountColumnsRow = {
  visits: number;
  publicBookingCount: number;
  adminBookingCount: number;
};

type ContactCountFields = Pick<
  ContactRecord,
  "visits" | "publicBookingCount" | "adminBookingCount"
>;

/** Map a row's plaintext count columns (or a missing row) to the camelCase
 * count fields, defaulting to zero. */
const countFieldsFromRow = (
  row: CountColumnsRow | null,
): ContactCountFields => ({
  adminBookingCount: row?.adminBookingCount ?? 0,
  publicBookingCount: row?.publicBookingCount ?? 0,
  visits: row?.visits ?? 0,
});

/** One contact's stored row: the plaintext counters plus the owner-encrypted
 * note. */
type ContactRow = CountColumnsRow & { statsBlob: OwnerKeyEncrypted | "" };

/** One contact's stored row with its hash and encrypted booking tokens, for
 * batched multi-channel reads. */
export type ContactPreferenceRow = ContactRow & {
  attendeeTokensBlob: string;
  contactHash: string;
};

/** Select full preference rows for a set of contact hashes in one query. */
export const contactPreferencesStatement = (
  hashes: readonly string[],
): RowsStatement<ContactPreferenceRow> =>
  typedSql<RowsStatement<ContactPreferenceRow>>(
    from(tables.contact_preferences)
      .where({ contactHash: [...hashes] })
      .pick(
        "contactHash",
        "visits",
        "publicBookingCount",
        "adminBookingCount",
        "statsBlob",
        "attendeeTokensBlob",
      ),
  );

/** Decode an already-loaded contact row into its counts and decrypted note. */
export const decodeContactRow = async (
  row: ContactRow | null,
  privateKey: CryptoKey,
): Promise<ContactRecord> => ({
  ...(await parseStats(row?.statsBlob ?? "", privateKey)),
  ...countFieldsFromRow(row),
});

/** Load a contact's full record (counts and decrypted note) by its one-way
 * contact hash, using the request's private key to open the encrypted note. */
export const getContactRecord = async (
  hash: string,
  privateKey: CryptoKey,
): Promise<ContactRecord> => {
  const row = await queryOne<ContactRow>(
    preferenceOf(hash).pick(
      "visits",
      "publicBookingCount",
      "adminBookingCount",
      "statsBlob",
    ),
  );
  return decodeContactRow(row, privateKey);
};
export const getContactCounts = async (
  hashes: string[],
  privateKey: CryptoKey,
): Promise<number[]> => {
  if (hashes.length === 0) return [];
  const byHash = await loadStatsBlobs(hashes);
  return Promise.all(
    hashes.map(
      async (h) =>
        (await parseStats(byHash.get(h) ?? "", privateKey)).contactCount,
    ),
  );
};

const statsToBlob = (stats: ContactStats): StatsBlob =>
  mapFields(stats, {
    c: "contactCount",
    n: "adminNotes",
    s: "lastSubject",
    sc: "sentCount",
    t: "lastContact",
  });

const saveStats = async (
  hash: string,
  stats: ContactStats,
  lastActivity = nowMs(),
): Promise<SqlStatement> =>
  insertInto(
    tables.contact_preferences,
    {
      contactHash: hash,
      lastActivity,
      statsBlob: await encryptWithOwnerKey(
        statsJson.write(statsToBlob(stats), "contact_preferences.stats_blob"),
        settingsRead.publicKey,
      ),
    },
    {
      onConflict: {
        on: ["contactHash"],
        take: ["statsBlob", "lastActivity"],
      },
    },
  );

const updateStatsForHashes = async (
  hashes: string[],
  privateKey: CryptoKey,
  change: (current: ContactStats) => ContactStats,
): Promise<void> => {
  if (hashes.length === 0) return;
  const lastActivity = nowMs();
  const byHash = await loadStatsBlobs(hashes);
  const statements = await Promise.all(
    hashes.map(async (hash) =>
      saveStats(
        hash,
        change(await parseStats(byHash.get(hash) ?? "", privateKey)),
        lastActivity,
      ),
    ),
  );
  await executeBatch(statements);
};

export const recordContacts = (
  hashes: string[],
  subject: string,
  privateKey: CryptoKey,
): Promise<void> => {
  const contactedAt = nowIso();
  return updateStatsForHashes(hashes, privateKey, (current) => ({
    ...current,
    contactCount: current.contactCount + 1,
    lastContact: contactedAt,
    lastSubject: subject,
  }));
};

/** Overwrite a contact's full record from the /admin/history editor: the
 * plaintext counters and the owner-encrypted stats (including the admin note)
 * in a single atomic upsert. Encryption needs only the public key, so this is
 * symmetric with {@link getContactRecord}'s decrypting read. */
export const saveContactRecord = async (
  hash: string,
  record: ContactRecord,
): Promise<void> => {
  const blob = await encryptWithOwnerKey(
    statsJson.write(statsToBlob(record), "contact_preferences.stats_blob"),
    settingsRead.publicKey,
  );
  await execute(
    insertInto(
      tables.contact_preferences,
      {
        adminBookingCount: record.adminBookingCount,
        contactHash: hash,
        lastActivity: nowMs(),
        publicBookingCount: record.publicBookingCount,
        statsBlob: blob,
        visits: record.visits,
      },
      {
        onConflict: {
          on: ["contactHash"],
          take: [
            "visits",
            "publicBookingCount",
            "adminBookingCount",
            "statsBlob",
            "lastActivity",
          ],
        },
      },
    ),
  );
};
