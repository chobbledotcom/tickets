/**
 * processed_sms_inbound table operations.
 *
 * Short-lived idempotency ledger for inbound SMS webhook ids. The stable
 * gateway id is stored without message content or sender details so replayed
 * `sms:received` events cannot create duplicate activity-log entries.
 */

import {
  type ActivityToLog,
  logActivities,
  logClaimedActivity,
} from "#db/activity-log.ts";
import { pruneRowsBefore } from "#db/record-table.ts";
import { tables } from "#db/select/tables.ts";
import { insertInto } from "#db/write.ts";
import { nowIso } from "#shared/now.ts";

/** Only a gateway id can distinguish a replay from two identical replies. */
export const claimProcessedSmsInbound = async (
  webhookId: string,
  activity: ActivityToLog,
): Promise<boolean> => {
  if (webhookId === "") {
    await logActivities([activity]);
    return true;
  }
  const stmt = insertInto(
    tables.processed_sms_inbound,
    { created: nowIso(), webhookId },
    { or: "IGNORE" },
  );
  return logClaimedActivity(stmt, activity);
};

/** Prune rows older than the given ISO cutoff. */
export const pruneProcessedSmsInboundBefore = pruneRowsBefore(
  tables.processed_sms_inbound,
);
