/**
 * Re-encrypt legacy env-key activity-log messages to the owner key. A dump plus
 * DB_ENCRYPTION_KEY can otherwise read the whole history.
 *
 * Only the public key is needed, so it runs unattended.
 *
 * It is resumable without a row cursor: a converted row no longer matches the
 * `enc:` prefix, so each batch shrinks the remaining set.
 */

import { decrypt, ENCRYPTION_PREFIX } from "#crypto/encryption.ts";
import { encryptWithOwnerKey } from "#crypto/hybrid.ts";

import type { EnvKeyEncrypted } from "#crypto/sealed.ts";
import { executeBatch, queryAll } from "#db/client.ts";
import { tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";
import { update } from "#db/write.ts";
import { ACTIVITY_LOG_BACKFILL_BATCH } from "#shared/limits.ts";
import { logDebug } from "#shared/logger/index.ts";

/** Legacy env-key row awaiting re-encryption. */
// The batch query filters on the env-key prefix, so every fetched message is
// legacy env-key ciphertext.
type LegacyRow = { id: number; message: EnvKeyEncrypted };

export const ACTIVITY_LOG_BACKFILL_COMPLETE = "complete";

/**
 * Re-encrypt one batch of legacy env-key rows to the owner key. Returns the
 * number of rows converted (0 when none remain). All the rewrites land in a
 * single transactional `executeBatch`, so a batch costs two subrequests (the
 * SELECT and the batched write) however large it is.
 */
export const backfillActivityLogBatch = async (
  publicKey: string,
): Promise<number> => {
  const rows = await queryAll<LegacyRow>(
    sql`SELECT id, message FROM activity_log WHERE message LIKE ${`${ENCRYPTION_PREFIX}%`} ORDER BY id LIMIT ${ACTIVITY_LOG_BACKFILL_BATCH}`,
  );
  if (rows.length === 0) return 0;
  const updates = await Promise.all(
    rows.map(async (row) =>
      update(tables.activity_log, {
        message: await encryptWithOwnerKey(
          await decrypt(row.message),
          publicKey,
        ),
      }).where({ id: row.id }),
    ),
  );
  await executeBatch(updates);
  return rows.length;
};

export const runActivityLogBackfill = async (
  publicKey: string,
): Promise<number> => {
  const converted = await backfillActivityLogBatch(publicKey);
  if (converted > 0) {
    logDebug("Backfill", `activity_log: re-encrypted ${converted} rows`);
  }
  return converted;
};
