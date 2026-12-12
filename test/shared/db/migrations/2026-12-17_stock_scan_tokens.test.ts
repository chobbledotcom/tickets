import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { runUpgradeFromRelease } from "#test-utils/migrations.ts";
import { rawDbClient, runWrite } from "#test-utils/raw-db.ts";

const PREVIOUS_RELEASE =
  "Keep an image unavailable after a request starts its deletion";
const MIGRATION_ID = "2026-12-17_stock_scan_tokens";

const queryPlanDetails = async (
  statement: string,
  args: string[] = [],
): Promise<string[]> => {
  const result = await rawDbClient().execute({
    args,
    sql: `EXPLAIN QUERY PLAN ${statement}`,
  });
  return result.rows.map((row) => String(row.detail ?? ""));
};

describeWithEnv("db > migrations > stock scan tokens", { db: true }, () => {
  it("backfills unique tokens for multiple rows, stays idempotent, and uses full unique indexes on lookups", async () => {
    // Simulate a pre-migration database where the columns exist (blank) before
    // the full unique indexes are installed.
    await runWrite(sql`DROP INDEX IF EXISTS idx_stock_locations_scan_token`);
    await runWrite(sql`DROP INDEX IF EXISTS idx_stock_items_scan_token`);
    await runWrite(
      sql`INSERT INTO stock_locations (kind, path, path_index, name, notes, status, revision, scan_token, scan_token_index)
          VALUES ('site', 'WH1', 'idx-wh1', 'Warehouse 1', '', 'active', 1, '', ''),
                 ('site', 'WH2', 'idx-wh2', 'Warehouse 2', '', 'active', 1, '', '')`,
    );
    await runWrite(
      sql`INSERT INTO stock_items (location_id, item_kind, tracking_mode, sku, sku_index, name, description, quantity, status, revision, scan_token, scan_token_index)
          VALUES (1, 'primary', 'unit', 'TENT-1', 'idx-tent-1', 'Tent 1', '', 1, 'available', 1, '', ''),
                 (2, 'primary', 'unit', 'TENT-2', 'idx-tent-2', 'Tent 2', '', 1, 'available', 1, '', '')`,
    );

    await runUpgradeFromRelease(PREVIOUS_RELEASE, MIGRATION_ID);

    const locs = await rawDbClient().execute(
      "SELECT id, scan_token, scan_token_index FROM stock_locations ORDER BY id",
    );
    const items = await rawDbClient().execute(
      "SELECT id, scan_token, scan_token_index FROM stock_items ORDER BY id",
    );
    const allRows = [...locs.rows, ...items.rows];
    expect(allRows).toHaveLength(4);
    const indexes = allRows.map((row) => String(row.scan_token_index ?? ""));
    for (const row of allRows) {
      expect(String(row.scan_token ?? "")).not.toBe("");
      expect(String(row.scan_token_index ?? "")).not.toBe("");
    }
    expect(new Set(indexes).size).toBe(4);

    // Re-running when every row already has a token is a no-op and preserves tokens.
    await runUpgradeFromRelease(PREVIOUS_RELEASE, MIGRATION_ID);
    const afterRerun = await rawDbClient().execute(
      "SELECT scan_token_index FROM stock_locations ORDER BY id",
    );
    expect(afterRerun.rows.map((row) => String(row.scan_token_index))).toEqual(
      indexes.slice(0, 2),
    );

    // Full unique indexes serve both parameterized QR scan lookups and blank-index anomaly checks.
    expect(
      (
        await queryPlanDetails(
          "SELECT id FROM stock_items WHERE scan_token_index = ? LIMIT 1",
          ["probe"],
        )
      ).join(" "),
    ).toContain("USING COVERING INDEX idx_stock_items_scan_token");
    expect(
      (
        await queryPlanDetails(
          "SELECT id FROM stock_locations WHERE scan_token_index = ? LIMIT 1",
          ["probe"],
        )
      ).join(" "),
    ).toContain("USING COVERING INDEX idx_stock_locations_scan_token");
    expect(
      (
        await queryPlanDetails(
          "SELECT id FROM stock_items WHERE scan_token_index = '' ORDER BY id LIMIT 10",
        )
      ).join(" "),
    ).toContain("USING COVERING INDEX idx_stock_items_scan_token");
  });
});
