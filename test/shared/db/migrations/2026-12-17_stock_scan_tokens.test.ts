import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { runUpgradeFromRelease } from "#test-utils/migrations.ts";
import { rawDbClient, runWrite } from "#test-utils/raw-db.ts";

const PREVIOUS_RELEASE =
  "Keep an image unavailable after a request starts its deletion";
const MIGRATION_ID = "2026-12-17_stock_scan_tokens";

describeWithEnv("db > migrations > stock scan tokens", { db: true }, () => {
  it("backfills unique permanent scan tokens for existing stock locations and items", async () => {
    await runWrite(
      sql`INSERT INTO stock_locations (kind, path, path_index, name, notes, status, revision, scan_token, scan_token_index) VALUES ('site', 'WH1', 'idx-wh1', 'Warehouse', '', 'active', 1, '', '')`,
    );
    await runWrite(
      sql`INSERT INTO stock_items (location_id, item_kind, tracking_mode, sku, sku_index, name, description, quantity, status, revision, scan_token, scan_token_index) VALUES (1, 'primary', 'unit', 'TENT-1', 'idx-tent-1', 'Tent', '', 1, 'available', 1, '', '')`,
    );

    await runUpgradeFromRelease(PREVIOUS_RELEASE, MIGRATION_ID);

    const loc = await rawDbClient().execute(
      "SELECT scan_token, scan_token_index FROM stock_locations WHERE id = 1",
    );
    const item = await rawDbClient().execute(
      "SELECT scan_token, scan_token_index FROM stock_items WHERE id = 1",
    );
    expect(String(loc.rows[0]?.scan_token ?? "")).not.toBe("");
    expect(String(loc.rows[0]?.scan_token_index ?? "")).not.toBe("");
    expect(String(item.rows[0]?.scan_token ?? "")).not.toBe("");
    expect(String(item.rows[0]?.scan_token_index ?? "")).not.toBe("");
    expect(loc.rows[0]?.scan_token_index).not.toBe(
      item.rows[0]?.scan_token_index,
    );
  });
});
