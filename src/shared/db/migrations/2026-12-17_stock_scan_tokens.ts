/** Add permanent QR scan tokens and partial unique blind indexes to stock tables. */

import { chunk } from "@std/collections/chunk";
import { encrypt } from "#crypto/encryption.ts";
import { hmacHash } from "#crypto/hashing.ts";
import { generateSecureToken } from "#crypto/utils.ts";
import { executeBatch, queryBatchPrimary } from "#db/client.ts";
import { sql, sqlName } from "#db/sql.ts";
import { SCAN_TOKEN_BYTES } from "#db/stock/revision-writes.ts";
import { requireValue } from "#shared/required-value.ts";
import { STOCK_TARGET_TABLES } from "#shared/stock/targets.ts";
import { schemaMigration } from "./define.ts";

const TARGET_TABLES = Object.values(STOCK_TARGET_TABLES);
const BACKFILL_BATCH_SIZE = 100;

const backfillScanTokens = async (): Promise<void> => {
  const results = await queryBatchPrimary(
    TARGET_TABLES.map(
      (tableName) =>
        sql`SELECT id FROM ${sqlName(tableName)} WHERE scan_token_index = ''`,
    ),
  );
  const missing = TARGET_TABLES.flatMap((tableName, index) =>
    requireValue(
      results[index],
      `scan token query missing for ${tableName}`,
    ).rows.map((row) => ({ id: Number(row.id), tableName })),
  );
  for (const batch of chunk(missing, BACKFILL_BATCH_SIZE)) {
    const updates = await Promise.all(
      batch.map(async ({ id, tableName }) => {
        const token = generateSecureToken(SCAN_TOKEN_BYTES);
        const [sealedToken, tokenIndex] = await Promise.all([
          encrypt(token),
          hmacHash(token),
        ]);
        return sql`UPDATE ${sqlName(tableName)} SET scan_token = ${sealedToken}, scan_token_index = ${tokenIndex} WHERE id = ${id} AND scan_token_index = ''`;
      }),
    );
    await executeBatch(updates);
  }
};

export default schemaMigration(
  "2026-12-17_stock_scan_tokens",
  "Add permanent QR scan tokens (scan_token and scan_token_index) to stock locations and stock items, backfill existing rows in bounded batches, and install partial unique blind indexes.",
  {
    columns: {
      stock_items: ["scan_token", "scan_token_index"],
      stock_locations: ["scan_token", "scan_token_index"],
    },
    indexes: ["idx_stock_items_scan_token", "idx_stock_locations_scan_token"],
  },
  backfillScanTokens,
);
