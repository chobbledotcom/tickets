/** Add permanent QR scan tokens and blind indexes to stock locations and items. */

import { encrypt } from "#crypto/encryption.ts";
import { hmacHash } from "#crypto/hashing.ts";
import { generateSecureToken } from "#crypto/utils.ts";
import { sql, sqlName } from "#db/sql.ts";
import { STOCK_TARGET_TABLES } from "#shared/stock/targets.ts";
import { schemaMigration } from "./define.ts";

const SCAN_TOKEN_BYTES = 16;

export default schemaMigration(
  "2026-12-17_stock_scan_tokens",
  "Add permanent QR scan tokens (scan_token and scan_token_index) to stock locations and stock items, and backfill any existing rows.",
  {
    columns: {
      stock_items: ["scan_token", "scan_token_index"],
      stock_locations: ["scan_token", "scan_token_index"],
    },
    indexes: ["idx_stock_items_scan_token", "idx_stock_locations_scan_token"],
  },
  async ({ getDb }) => {
    const db = getDb();
    for (const tableName of Object.values(STOCK_TARGET_TABLES)) {
      const { rows } = await db.execute(
        sql`SELECT id FROM ${sqlName(tableName)} WHERE scan_token_index = ''`,
      );
      for (const row of rows) {
        const token = generateSecureToken(SCAN_TOKEN_BYTES);
        const [sealedToken, index] = await Promise.all([
          encrypt(token),
          hmacHash(token),
        ]);
        await db.execute(
          sql`UPDATE ${sqlName(tableName)} SET scan_token = ${sealedToken}, scan_token_index = ${index} WHERE id = ${Number(row.id)}`,
        );
      }
    }
  },
);
