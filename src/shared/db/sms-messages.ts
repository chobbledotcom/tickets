/**
 * sms_messages table operations.
 *
 * A lean, PII-free map from the gateway's message id to the attendee a text
 * was sent to. Delivery and failure webhooks can then be attributed to the
 * right attendee. Message content and recipient numbers are NOT stored here —
 * they live only in the (encrypted) activity log. Rows are deleted on a
 * terminal status event and pruned by age as a backstop.
 */

import { logClaimedActivity } from "#db/activity-log.ts";
import { execute, queryOnePrimary } from "#db/client.ts";
import { pruneRowsBefore } from "#db/record-table.ts";
import { tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";
import { deleteFrom, insertInto } from "#db/write.ts";
import { nowIso } from "#shared/now.ts";

interface SmsMessageRow {
  attendee_id: number;
  id: number;
  listing_id: number;
}

const COLUMNS = sql`id, attendee_id, listing_id`;

/** Record a sent message's gateway id against its attendee. */
export const recordSmsMessage = async (input: {
  attendeeId: number;
  listingId: number;
  providerId: string;
}): Promise<void> => {
  await execute(
    insertInto(tables.sms_messages, {
      attendeeId: input.attendeeId,
      created: nowIso(),
      listingId: input.listingId,
      providerId: input.providerId,
    }),
  );
};

/** Find the message a status event refers to, by the gateway's message id. */
export const getSmsMessageByProviderId = (
  providerId: string,
): Promise<SmsMessageRow | null> =>
  providerId === ""
    ? Promise.resolve(null)
    : queryOnePrimary<SmsMessageRow>(
        sql`SELECT ${COLUMNS} FROM sms_messages WHERE provider_id = ${providerId} LIMIT 1`,
      );

/** Only the first terminal report can remove the message and record its status. */
export const recordSmsStatus = async (
  providerId: string,
  message: string,
): Promise<void> => {
  const row = await getSmsMessageByProviderId(providerId);
  if (!row) return;
  const claim = deleteFrom(tables.sms_messages).where({
    id: row.id,
    providerId,
  });
  await logClaimedActivity(claim, {
    attendeeId: row.attendee_id,
    listing: row.listing_id,
    message,
  });
};

/** Prune rows older than the given ISO cutoff (backstop for missed webhooks). */
export const pruneSmsMessagesBefore = pruneRowsBefore(tables.sms_messages);
