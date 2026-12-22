/**
 * Messages are encrypted with the owner's public key, so a database dump plus
 * DB_ENCRYPTION_KEY cannot read them. Only an authenticated admin, whose
 * password unwraps the private key, can.
 *
 * A write needs only the public key, which a set-up site always has. An
 * unauthenticated caller such as a webhook or the error logger still logs.
 *
 * Legacy rows carry the older env-key format and stay readable.
 * {@link decryptLogMessage} routes by prefix.
 */

import { decrypt } from "#crypto/encryption.ts";
import {
  decryptWithOwnerKey,
  encryptWithOwnerKey,
  HYBRID_PREFIX,
} from "#crypto/hybrid.ts";

import type { EnvKeyEncrypted, OwnerKeyEncrypted } from "#crypto/sealed.ts";
import { attendeeByToken } from "#db/attendees/create-batch.ts";
import {
  executeBatchWithResults,
  requireOne,
  resultRows,
  type TxScope,
} from "#db/client.ts";
import { projectPageRows, readPart } from "#db/fill-together.ts";
import { batchOnScope } from "#db/scope-batch.ts";
import { desc, valued } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Matching, Node } from "#db/select/shape.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { loadKeys } from "#db/settings/load.ts";
import { settingsRead } from "#db/settings/read.ts";
import { type RowsStatement, type SqlStatement, sql } from "#db/sql.ts";
import { type InsertOptions, insertInto } from "#db/write.ts";
import { isNullish } from "#fp";
import { nowIso } from "#shared/now.ts";
import { requireValue } from "#shared/required-value.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";

/** A stored log message: owner-key ciphertext for rows written since the
 * keypair existed, env-key ciphertext for legacy rows not yet re-encrypted.
 * The format prefix routes decryption at runtime. */
type StoredLogMessage = OwnerKeyEncrypted | EnvKeyEncrypted;

/** Activity log entry as callers see it: the message decrypted to plaintext. */
export interface ActivityLogEntry {
  attendeeId: number | null;
  created: string;
  listingId: number | null;
  message: string;
}

/** An activity log row as stored — the message is still sealed ciphertext.
 * Its crypto cannot be a codec: the write key is resolved at runtime and the
 * read key is the per-request private key. {@link decryptLogRows} turns these
 * rows into plaintext {@link ActivityLogEntry}s. */
type StoredActivityLogEntry = Omit<DecodedRowOf<"activity_log">, "id">;

/** The primary key orders entries even when their timestamps match. */
const newestEntries = from(tables.activity_log).orderBy((entry) => [
  desc(entry.id),
]);

const logRows = (
  limit: number,
  where: Matching<Node<"activity_log">> = {},
): RowsStatement<StoredActivityLogEntry> =>
  newestEntries
    .where(where)
    .limit(limit)
    .pick("attendeeId", "created", "listingId", "message");

const decryptLogMessage = (
  message: StoredLogMessage,
  privateKey: CryptoKey | null,
): Promise<string> =>
  // The prefix is the runtime discriminator between the union's two kinds —
  // the narrowing the type system cannot see, asserted per branch.
  message.startsWith(HYBRID_PREFIX)
    ? decryptWithOwnerKey(message as OwnerKeyEncrypted, privateKey as CryptoKey)
    : decrypt(message as EnvKeyEncrypted);

/**
 * The owner public key, loading it into the settings snapshot on demand if a
 * mid-request cache reset (setup, restore, database reset) blanked it. A set-up
 * site always has one in the DB, so this trusts that rather than falling back to
 * the env key. Only genuinely pre-setup does it stay empty (and encryption then
 * throws, which the error logger swallows).
 */
const ownerPublicKey = async (): Promise<string> => {
  if (settingsRead.publicKey) return settingsRead.publicKey;
  await loadKeys([CONFIG_KEYS.PUBLIC_KEY]);
  if (settingsRead.publicKey) return settingsRead.publicKey;
  // A concurrent cache reset can blank the snapshot during loadKeys. Read the
  // stored row into a local binding so that reset cannot lose it.
  const row = await requireOne<{ value: string }>(
    sql`SELECT value FROM settings WHERE key = ${CONFIG_KEYS.PUBLIC_KEY}`,
  );
  return row.value;
};

/** Accept an listing ID as a number or an object with `.id` */
type ListingRef = number | { id: number };

/** Extract listing ID from an ListingRef */
const toListingId = (listing?: ListingRef | null): number | null =>
  isNullish(listing)
    ? null
    : typeof listing === "number"
      ? listing
      : listing.id;

/** One thing to record in the log: what happened, and which listing/attendee it
 * happened to. */
export type ActivityToLog = {
  message: string;
  listing?: ListingRef | null | undefined;
  attendeeId?: number | null | undefined;
};

const activityInsert = async (
  activity: ActivityToLog,
  publicKey: string,
  options?: InsertOptions<"activity_log">,
) => {
  const line = await sealedLine(activity, publicKey);
  return insertInto(
    tables.activity_log,
    {
      attendeeId: activity.attendeeId ?? null,
      created: nowIso(),
      listingId: line.listingId,
      message: line.message,
    },
    options,
  );
};

/** Seal a log entry for the batch that owns the change. */
export const activityStatement = async (
  activity: ActivityToLog,
  options?: InsertOptions<"activity_log">,
) => activityInsert(activity, await ownerPublicKey(), options);

/** The claim and log commit together. A replay changes no row. */
export const logClaimedActivity = async (
  claim: SqlStatement,
  activity: ActivityToLog,
): Promise<boolean> => {
  const insert = await activityStatement(activity, {
    when: valued<boolean>(sql`changes() = 1`),
  });
  const [, logged] = await executeBatchWithResults([claim, insert]);
  return logged.rowsAffected > 0;
};

/**
 * Log several activities as ONE write. A booking with many lines records a
 * line apiece, and one insert per line eats the edge subrequest budget. A
 * batch costs one round-trip for any count, and either all land or none does.
 * Returns the stored rows in the same order, with their plaintext messages. A
 * caller can pass its open write transaction so the log and action commit
 * together.
 */
export const logActivities = async (
  activities: readonly ActivityToLog[],
  transaction?: TxScope,
): Promise<ActivityLogEntry[]> => {
  if (activities.length === 0) return [];
  const publicKey = await ownerPublicKey();
  const statements = await Promise.all(
    activities.map(async (activity) => {
      const insert = await activityInsert(activity, publicKey);
      return insert.returning("id", "created", "attendeeId", "listingId");
    }),
  );
  const results = await batchOnScope(statements, transaction);
  return results.map((result, index) => ({
    // The batch hands back plain result sets, so the row type is named here.
    ...requireValue(
      resultRows<Omit<ActivityLogEntry, "message">>(result)[0],
      "Activity log row missing",
    ),
    message: requireValue(activities[index], "Activity log input missing")
      .message,
  }));
};

/** Log one activity, through the shared many-activity write. Optionally
 * associate it with a listing and/or attendee so admin views can filter the log
 * by either.
 */
export const logActivity = async (
  message: string,
  listing?: ListingRef | null,
  attendeeId?: number | null,
  transaction?: TxScope,
): Promise<ActivityLogEntry> =>
  requireValue(
    (await logActivities([{ attendeeId, listing, message }], transaction))[0],
    "Activity log row missing",
  );

/** One activity line a booking batch records: its listing, and its message
 * already sealed with the owner public key. */
export type BookedActivity = {
  listingId: number | null;
  message: StoredLogMessage;
};

/** The listing id and sealed message one activity line reduces to — the shape
 * a stored row carries whatever resolves the attendee. */
const sealedLine = async (
  activity: ActivityToLog,
  publicKey: string,
): Promise<BookedActivity> => ({
  listingId: toListingId(activity.listing),
  message: await encryptWithOwnerKey(activity.message, publicKey),
});

/** Seal a booking's activity lines for a create batch. Each message is
 * encrypted with the owner public key, and the listing reference reduces to
 * its id. Each line names the attendee that the batch itself inserts. The
 * seal drops the caller's attendee reference, and the statements resolve the
 * attendee from the batch's own ticket token instead. */
export const sealBookedActivities = async (
  activities: readonly ActivityToLog[],
): Promise<BookedActivity[]> => {
  const publicKey = await ownerPublicKey();
  return Promise.all(
    activities.map((activity) => sealedLine(activity, publicKey)),
  );
};

/** The activity lines a create batch records, as plain statements. The
 * attendee row does not exist yet, so each insert resolves it from the
 * batch's ticket token. The booking rows, modifier usages, and ledger legs
 * in that batch use the same resolution. */
export const bookingActivityStatements = (
  activities: readonly BookedActivity[],
  tokenIndex: string,
): SqlStatement[] =>
  activities.map((activity) =>
    insertInto(tables.activity_log, {
      attendeeId: valued<number | null>(attendeeByToken(tokenIndex)),
      created: nowIso(),
      listingId: activity.listingId,
      message: activity.message,
    }),
  );

/**
 * Decrypt the messages of a batch of raw activity log rows. The session
 * private key is read from the current request only when at least one row
 * uses the owner-key format. Purely legacy env-key rows (or an empty result)
 * decrypt without a key, so such pages render when no key is in scope.
 */
const decryptLogRows = async (
  rows: StoredActivityLogEntry[],
): Promise<ActivityLogEntry[]> => {
  const needsKey = rows.some((row) => row.message.startsWith(HYBRID_PREFIX));
  const privateKey = needsKey ? await requireRequestPrivateKey() : null;
  return Promise.all(
    rows.map(async (row) => ({
      attendeeId: row.attendeeId,
      created: row.created,
      listingId: row.listingId,
      message: await decryptLogMessage(row.message, privateKey),
    })),
  );
};

const activityFor = (where: (id: number) => Matching<Node<"activity_log">>) => {
  const part = (id: number, limit = 100) =>
    projectPageRows(logRows(limit, where(id)), decryptLogRows);
  return {
    part,
    read: (id: number, limit?: number) => readPart(part(id, limit)),
  };
};

export const { part: listingActivityPart, read: getListingActivityLog } =
  activityFor((listingId) => ({ listingId }));

export const { part: attendeeActivityPart, read: getAttendeeActivityLog } =
  activityFor((attendeeId) => ({ attendeeId }));

/** The extra row signals more history. Never open its message or look up its names. */
export const globalActivityReads = (limit: number) => {
  const visible = newestEntries.limit(limit);
  const activity = projectPageRows(logRows(limit + 1), async (rows) => {
    const hasNext = rows.length > limit;
    const entries = await decryptLogRows(hasNext ? rows.slice(0, limit) : rows);
    return { entries, hasNext };
  });
  return {
    activity,
    attendeeIds: visible.values((entry) => entry.attendeeId),
    listingIds: visible.values((entry) => entry.listingId),
  };
};
