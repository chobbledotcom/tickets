/** Add permanent QR scan tokens and full unique blind indexes to stock tables. */

import { encrypt } from "#crypto/encryption.ts";
import { hmacHash } from "#crypto/hashing.ts";
import { generateSecureToken } from "#crypto/utils.ts";
import {
  executeBatchWithoutCacheInvalidation,
  queryBatchPrimary,
} from "#db/client.ts";
import { sql, sqlName } from "#db/sql.ts";
import { requireValue } from "#shared/required-value.ts";
import { STOCK_TARGET_TABLES } from "#shared/stock/targets.ts";
import type { MigrationBuilder } from "./types.ts";

const SCAN_TOKEN_BYTES = 16;
const TARGET_TABLES = Object.values(STOCK_TARGET_TABLES);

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
  if (missing.length === 0) return;
  const updates = await Promise.all(
    missing.map(async ({ id, tableName }) => {
      const token = generateSecureToken(SCAN_TOKEN_BYTES);
      const [sealedToken, tokenIndex] = await Promise.all([
        encrypt(token),
        hmacHash(token),
      ]);
      return sql`UPDATE ${sqlName(tableName)} SET scan_token = ${sealedToken}, scan_token_index = ${tokenIndex} WHERE id = ${id} AND scan_token_index = ''`;
    }),
  );
  await executeBatchWithoutCacheInvalidation(updates);
};

export default ((context) =>
  context.additive({
    description:
      "Add permanent QR scan tokens (scan_token and scan_token_index) to stock locations and stock items, backfill existing rows, and install full unique blind indexes.",
    id: "2026-12-17_stock_scan_tokens",
    requires: {
      columns: {
        stock_items: ["scan_token", "scan_token_index"],
        stock_locations: ["scan_token", "scan_token_index"],
      },
      indexes: ["idx_stock_items_scan_token", "idx_stock_locations_scan_token"],
    },
    up: async () => {
      await context.applySchemaChanges({ tables: TARGET_TABLES });
      await backfillScanTokens();
      await context.syncIndexes();
    },
  })) satisfies MigrationBuilder;
