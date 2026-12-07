/**
 * Session-bound activity-log readers for tests.
 *
 * Activity-log messages are encrypted with the owner key, so reading them needs
 * the request's private key. In production those reads happen inside an
 * authenticated admin session; these wrappers reproduce that by running the
 * real reader inside the test owner's session context (see {@link
 * withTestSession}). A test that merely wants to assert "this action was
 * logged" can therefore call them exactly like the real functions — just
 * import from `#test-utils` instead of `#shared/db/activity-log.ts`.
 *
 * `logActivity` (a write) needs no session, so it is re-exported unchanged for
 * the convenience of files that both write and read the log.
 *
 * Tests that exercise the encryption itself, or the no-session fail-closed
 * path, should import the real readers from `#shared/db/activity-log.ts`.
 */

import { expect } from "@std/expect";
import { encrypt } from "#crypto/encryption.ts";
import type {
  ActivityLogEntry,
  ListingWithActivityLog,
} from "#db/activity-log.ts";
import * as activityLogDb from "#db/activity-log.ts";
import { execute, queryOne } from "#db/client.ts";
import { ALL_SETTINGS_KEYS, settings } from "#db/settings.ts";
import { sql } from "#db/sql.ts";
import { nowIso } from "#shared/now.ts";
import { withTestSession } from "#test-utils/session.ts";

export { logActivity } from "#db/activity-log.ts";

/** Insert a row encrypted with DB_ENCRYPTION_KEY (the pre-migration format). */
export const insertLegacyActivity = async (
  message: string,
): Promise<number> => {
  const result = await execute(
    sql`INSERT INTO activity_log (message, created, listing_id, attendee_id) VALUES (${await encrypt(message)}, ${nowIso()}, NULL, NULL)`,
  );
  return Number(result.lastInsertRowid);
};

/** Raw (still-encrypted) stored message for an activity-log row. */
export const rawActivityMessage = async (id: number): Promise<string> => {
  const row = await queryOne<{ message: string }>(
    sql`SELECT message FROM activity_log WHERE id = ${id}`,
  );
  if (!row) throw new Error(`Activity log entry not found: ${id}`);
  return row.message;
};

export const getAllActivityLog = (
  limit?: number,
): Promise<ActivityLogEntry[]> =>
  withTestSession(() => activityLogDb.getAllActivityLog(limit));

export const getListingActivityLog = (
  listingId: number,
  limit?: number,
): Promise<ActivityLogEntry[]> =>
  withTestSession(() => activityLogDb.getListingActivityLog(listingId, limit));

export const getAttendeeActivityLog = (
  attendeeId: number,
  limit?: number,
): Promise<ActivityLogEntry[]> =>
  withTestSession(() =>
    activityLogDb.getAttendeeActivityLog(attendeeId, limit),
  );

export const getListingWithActivityLogOrNull = (
  listingId: number,
  limit?: number,
): Promise<ListingWithActivityLog | null> =>
  withTestSession(() =>
    activityLogDb.getListingWithActivityLogOrNull(listingId, limit),
  );

/** True when the activity log holds an entry whose message equals `message`. */
export const wasActivityLogged = async (message: string): Promise<boolean> =>
  (await getAllActivityLog()).some((entry) => entry.message === message);

/** The decrypted messages currently in the activity log, for "was it logged" asserts. */
export const activityMessages = async (): Promise<string[]> =>
  (await getAllActivityLog()).map((entry) => entry.message);

/** The activity log's messages. A library write bumps the settings version,
 *  which leaves the snapshot at its defaults until it reloads, and the log's
 *  decryption needs the wrapped private key the snapshot holds. */
export const loggedMessages = async (): Promise<string[]> => {
  await settings.loadKeys(ALL_SETTINGS_KEYS);
  return activityMessages();
};

/** Assert that the activity log contains an entry whose message includes `text`. */
export const expectActivityLogged = async (text: string): Promise<void> => {
  const log = await getAllActivityLog();
  expect(log.some((entry) => entry.message.includes(text))).toBe(true);
};
