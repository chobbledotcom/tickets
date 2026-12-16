/** Fixed-size database pruning used by the maintenance task and owner actions. */

import { decrypt } from "#crypto/encryption.ts";
import { addressCachePruneStatement } from "#db/address-cache.ts";
import { attendeesRemoval } from "#db/attendees/delete.ts";
import { executeBatchWithResults, queryAll } from "#db/client.ts";
import { orphanIdsBatch } from "#db/orphan-attendees.ts";
import { PRUNE_SCAN_OPERATIONS_RETENTION_MS } from "#db/processed-scan-operations.ts";
import { among, equal, notEqual } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { type SqlStatement, sql, sqlList, sqlName } from "#db/sql.ts";
import { userRemoval } from "#db/users.ts";
import {
  refundAuthorityPrunableSql,
  refundAuthorityWorkSql,
} from "#payment/refund-authority-lifecycle.ts";
import { RECOVERY_PRUNABLE_NODES } from "#payment/sumup-recovery-machine-spec.ts";
import { mapWithState } from "#shared/fp-cells.ts";
import {
  CHECKOUT_BUNDLE_RETENTION_MS,
  MAINTENANCE_PRUNE_BATCH,
  PRUNE_CONTACTS_RETENTION_MS,
  PRUNE_LOGINS_RETENTION_MS,
  PRUNE_PAYMENTS_RETENTION_MS,
  PRUNE_SESSIONS_RETENTION_MS,
  PRUNE_SUMUP_RETENTION_MS,
  PRUNE_TOKENS_RETENTION_MS,
  PRUNE_UNUSED_STRINGS_RETENTION_MS,
  WEBHOOK_RETRY_WINDOW_DAYS,
} from "#shared/limits.ts";
import { logDebug } from "#shared/logger.ts";
import { isoBefore, now, nowMs } from "#shared/now.ts";
import { orphanRetentionCutoffIso } from "#shared/orphan-retention.ts";
import { requireValue } from "#shared/required-value.ts";
import { SQUARE_LINK_RETENTION_MS } from "#shared/square/limits.ts";
import { DAY_MS } from "#shared/time-constants.ts";
import { isPositiveSafeInteger } from "#shared/validation/number.ts";
import type { User } from "#types";

export interface DatabasePruningResult {
  checkpoint: string | null;
  fullBatch: boolean;
}

const boundedDelete = (table: string, where: SqlStatement): SqlStatement =>
  sql`DELETE FROM ${sqlName(table)}
         WHERE rowid IN (
           SELECT rowid FROM ${sqlName(table)} WHERE ${where}
           ORDER BY rowid LIMIT ${MAINTENANCE_PRUNE_BATCH}
         )`;

const paymentStatement = (): SqlStatement =>
  sql`DELETE FROM processed_payments
         WHERE rowid IN (
           SELECT payment.rowid
             FROM processed_payments AS payment
            WHERE payment.processed_at < ${isoBefore(PRUNE_PAYMENTS_RETENTION_MS)}
              -- A row with refund work on it is never pruned, however old it
              -- is, and however long ago the claim was taken. The retention
              -- window is measured from checkout, so a years-old booking
              -- refunded this morning is already past it — and a claim that
              -- outlives its run is exactly the case worth keeping: a keyless
              -- refund whose answer was lost holds on deliberately, because
              -- the row is the only record that money may already be on its
              -- way back. Deleting it would take the reference index and the
              -- returned-money marker with it, leaving a retry to send the
              -- same payout again.
              --
              -- Keeping it strands nothing: a refund run's stale claim is
              -- resumable by the next run for that attendee, and a stored
              -- placeholder's held work is finished by webhook redelivery or
              -- the attendee page's refresh route.
              -- This reader cannot decrypt, so it routes on the mirrors.
              AND payment.protected_state = ''
              AND NOT EXISTS (
                SELECT 1 FROM attendees AS attendee
                 WHERE attendee.id = payment.attendee_id
                   AND attendee.pii_payment_session_id = payment.payment_session_id
              )
              AND NOT EXISTS (
                SELECT 1
                  FROM payment_charges AS charge
                 WHERE charge.reference_index = payment.payment_reference_index
                   AND ${refundAuthorityWorkSql("charge.")}
              )
              AND (
                payment.failure_data != ''
                OR (
                  payment.attendee_id IS NOT NULL
                  AND (
                    payment.payment_reference = ''
                    OR NOT EXISTS (
                      SELECT 1 FROM attendees AS attendee
                       WHERE attendee.id = payment.attendee_id
                    )
                    OR EXISTS (
                      SELECT 1 FROM payment_charges AS charge
                       WHERE charge.reference_index = payment.payment_reference_index
                         AND ${refundAuthorityPrunableSql("charge.")}
                    )
                  )
                )
              )
            ORDER BY payment.rowid LIMIT ${MAINTENANCE_PRUNE_BATCH}
         )`;

const loginAttemptsExpired = (): SqlStatement => {
  const cutoff = nowMs() - PRUNE_LOGINS_RETENTION_MS;
  return sql`(locked_until IS NOT NULL AND locked_until < ${cutoff})
        OR (locked_until IS NULL AND last_attempt < ${cutoff})`;
};

const pruneStatements = (): SqlStatement[] => [
  paymentStatement(),
  // Prune only rows the recovery machine marks prunable. Keep any checkout
  // that can still hold unaccounted money, regardless of age. Deleting it
  // causes the harm the recovery task prevents.
  boundedDelete(
    "sumup_checkouts",
    sql`created_at < ${isoBefore(PRUNE_SUMUP_RETENTION_MS)} AND recovery_state IN (${sqlList(RECOVERY_PRUNABLE_NODES)})`,
  ),
  // Text staged by a checkout from the earlier release. The payments cutoff
  // covers the short checkouts. That release wrote `link_ends_at` for Stripe
  // too, so only the handle row marks a live Square link. When the expiry
  // task or a payment drops the handle, it writes that moment into
  // `link_ends_at`. The row then waits for the webhook retries after that
  // end, because a paid link drops its handle before the callback settles.
  // Past Square's own page lifetime plus the webhook window, no link can
  // take payment, so the text goes even if the handle row remains.
  boundedDelete(
    "checkout_pending_answers",
    sql`created_at < ${isoBefore(PRUNE_PAYMENTS_RETENTION_MS)}
       AND (
         link_ends_at IS NULL
         OR created_at < ${isoBefore(SQUARE_LINK_RETENTION_MS)}
         OR (
           link_ends_at < ${isoBefore(WEBHOOK_RETRY_WINDOW_DAYS * DAY_MS)}
           AND NOT EXISTS (
             SELECT 1 FROM square_link_ends AS handle
              WHERE handle.session_index = checkout_pending_answers.session_index
           )
         )
       )`,
  ),
  // Use the provider limits, not the current checkout window. Square can
  // report payment and drop its handle before the callback arrives.
  boundedDelete(
    "checkout_bundles",
    sql`created_at < ${isoBefore(CHECKOUT_BUNDLE_RETENTION_MS)}
       AND (
         session_index IS NULL
         OR created_at < ${isoBefore(SQUARE_LINK_RETENTION_MS)}
       )`,
  ),
  // A Square link stops taking payment after Square's 180-day lifetime at the
  // latest. A handle row older than that plus the webhook window holds nothing
  // worth ending. Younger rows stay until the expiry task observes their end.
  boundedDelete(
    "square_link_ends",
    sql`created_at < ${isoBefore(SQUARE_LINK_RETENTION_MS)}`,
  ),
  boundedDelete(
    "strings",
    sql`used_count = 0
       AND created < ${isoBefore(PRUNE_UNUSED_STRINGS_RETENTION_MS)}`,
  ),
  addressCachePruneStatement(),
  boundedDelete(
    "sessions",
    sql`expires < ${nowMs() - PRUNE_SESSIONS_RETENTION_MS}`,
  ),
  boundedDelete("login_attempts", loginAttemptsExpired()),
  boundedDelete(
    "token_attempts",
    sql`last_attempt < ${nowMs() - PRUNE_TOKENS_RETENTION_MS}`,
  ),
  boundedDelete(
    "contact_preferences",
    sql`unsubscribed = 0 AND last_activity < ${nowMs() - PRUNE_CONTACTS_RETENTION_MS}`,
  ),
  // A replay ledger row guards one offline delivery's retry, and a device
  // only retries while its saved cache is valid. Past the retention window
  // no retry can still admit, so the row — and the digest it holds — goes.
  boundedDelete(
    "processed_scan_operations",
    sql`created < ${isoBefore(PRUNE_SCAN_OPERATIONS_RETENTION_MS)}`,
  ),
];

const orphanStatements = (): SqlStatement[] => {
  if (!settingsRead.autoPurgeOrphans) return [];
  const orphanIds = orphanIdsBatch(
    orphanRetentionCutoffIso(settingsRead.orphanPurgeRetention, nowMs()),
    MAINTENANCE_PRUNE_BATCH,
  );
  return [...attendeesRemoval(orphanIds)];
};

type InviteCandidate = Pick<User, "id" | "inviteExpiry">;

type InvitePage = {
  checkpoint: string | null;
  expiredIds: number[];
  hasMore: boolean;
};

const checkpointId = (checkpoint: string | null): number | null => {
  if (checkpoint === null) return null;
  const id = Number(checkpoint);
  if (!isPositiveSafeInteger(id)) {
    throw new Error(`Invalid invite pruning checkpoint: ${checkpoint}`);
  }
  return id;
};

const expiredInvitePage = async (
  checkpoint: string | null,
): Promise<InvitePage> => {
  const position = checkpointId(checkpoint);
  const rows = await queryAll<InviteCandidate>(
    sql`SELECT id, invite_expiry AS inviteExpiry FROM users
      WHERE wrapped_data_key IS NULL
        AND password_hash = ''
        AND invite_expiry IS NOT NULL
        AND (${position} IS NULL OR id > ${position})
      ORDER BY id
      LIMIT ${MAINTENANCE_PRUNE_BATCH + 1}`,
  );
  const candidates = rows.slice(0, MAINTENANCE_PRUNE_BATCH);
  const cutoff = now().getTime();
  const inviteStates = await Promise.all(
    candidates.map(async (row) => ({
      expired:
        new Date(
          await decrypt(
            requireValue(row.inviteExpiry, "Invite expiry missing"),
          ),
        ).getTime() < cutoff,
      id: row.id,
    })),
  );
  const hasMore = rows.length > MAINTENANCE_PRUNE_BATCH;
  return {
    checkpoint: hasMore
      ? String(
          requireValue(candidates.at(-1), "Invite candidate page entry missing")
            .id,
        )
      : null,
    expiredIds: inviteStates
      .filter(({ expired }) => expired)
      .map(({ id }) => id),
    hasMore,
  };
};

const inviteStatements = (ids: number[]): SqlStatement[] => {
  if (ids.length === 0) return [];
  return userRemoval(
    from(tables.users)
      .where((user) => [
        among(user.id, ids),
        equal(user.wrappedDataKey, null),
        equal(user.passwordHash, ""),
        notEqual(user.inviteExpiry, null),
      ])
      .values((user) => user.id),
  );
};

const lastResultIndexes = (batches: SqlStatement[][]): number[] =>
  mapWithState(batches, -1, (previous, batch) => {
    const next = previous + batch.length;
    return [next, next] as const;
  });

export const runDatabasePruning = async (
  checkpoint: string | null = null,
): Promise<DatabasePruningResult> => {
  const invitePage = await expiredInvitePage(checkpoint);
  const batches = [
    ...pruneStatements().map((statement) => [statement]),
    orphanStatements(),
    inviteStatements(invitePage.expiredIds),
  ].filter((batch) => batch.length > 0);
  const results = await executeBatchWithResults(batches.flat());
  const fullBatch =
    invitePage.hasMore ||
    lastResultIndexes(batches).some(
      (index) =>
        requireValue(results[index], "Prune batch result missing")
          .rowsAffected === MAINTENANCE_PRUNE_BATCH,
    );
  const deleted = results.reduce(
    (total, result) => total + result.rowsAffected,
    0,
  );
  if (deleted > 0) logDebug("Prune", `deleted ${deleted} expired rows`);
  return { checkpoint: invitePage.checkpoint, fullBatch };
};
