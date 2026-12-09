import { sql } from "#db/sql.ts";
import { bareSchemaMigration } from "./define.ts";

export default bareSchemaMigration(
  "2026-12-10_optional_stock_listing",
  "Allow stock items without a listing on databases that hold the earlier rule.",
  async ({ getDb, recreateTable }) => {
    const old = await getDb().execute(sql`
      SELECT name FROM sqlite_schema
      WHERE type = 'table' AND name = 'stock_items'
        AND instr(sql, ${"item_kind <> 'primary' OR listing_id IS NOT NULL"}) > 0
    `);
    if (old.rows.length > 0) await recreateTable("stock_items");
  },
);
