import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { sql } from "#db/sql.ts";
import { StockScanTokenSchema } from "#shared/stock/labels-and-scans.ts";
import { addItem, itemBody, stockRoom } from "#test/blackbox/stock-items.ts";
import { addLocation } from "#test/blackbox/stock-locations.ts";
import { expectEncryptedAtRest } from "#test-utils/assertions.ts";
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
  it("backfills unique encrypted tokens, stays idempotent, resolves via scan, and uses partial unique indexes", async () => {
    const room = await stockRoom();
    const loc2 = await addLocation(room.api, ["bin", "B2"]);
    const item1 = await addItem(room.api, itemBody(room, { sku: "TENT-1" }));
    const item2 = await addItem(
      room.api,
      itemBody(room, { location_id: loc2.id, sku: "TENT-2" }),
    );

    // Simulate a pre-migration database where existing rows have blank token columns.
    await runWrite(sql`DROP INDEX IF EXISTS idx_stock_locations_scan_token`);
    await runWrite(sql`DROP INDEX IF EXISTS idx_stock_items_scan_token`);
    await runWrite(
      sql`UPDATE stock_locations SET scan_token = '', scan_token_index = ''`,
    );
    await runWrite(
      sql`UPDATE stock_items SET scan_token = '', scan_token_index = ''`,
    );

    await runUpgradeFromRelease(PREVIOUS_RELEASE, MIGRATION_ID);

    const readRaw = async () => {
      const locs = await rawDbClient().execute(
        "SELECT id, scan_token, scan_token_index FROM stock_locations ORDER BY id",
      );
      const items = await rawDbClient().execute(
        "SELECT id, scan_token, scan_token_index FROM stock_items ORDER BY id",
      );
      return [...locs.rows, ...items.rows].map((row) => ({
        id: Number(row.id),
        scanToken: String(row.scan_token ?? ""),
        scanTokenIndex: String(row.scan_token_index ?? ""),
      }));
    };

    const backfilled = await readRaw();
    expect(backfilled).toHaveLength(4);
    for (const row of backfilled) {
      expectEncryptedAtRest(row.scanToken);
      expect(row.scanTokenIndex).not.toBe("");
    }
    expect(new Set(backfilled.map((row) => row.scanTokenIndex)).size).toBe(4);

    // Re-running when every row already has a token is a no-op and preserves both columns on both tables.
    await runUpgradeFromRelease(PREVIOUS_RELEASE, MIGRATION_ID);
    expect(await readRaw()).toEqual(backfilled);

    // Every backfilled token decrypts cleanly to a valid scan token and resolves via the scan API.
    const itemTokens = await Promise.all(
      [item1.id, item2.id].map(async (id) => {
        const res = await room.api.get(`/api/admin/stock-items/${id}`);
        const token = (res.body as { item: { scan_token: string } }).item
          .scan_token;
        expect(v.safeParse(StockScanTokenSchema, token).success).toBe(true);
        const scan = await room.api.get(
          `/api/admin/warehouse/scan?q=${encodeURIComponent(`whi:${token}`)}`,
        );
        expect([scan.status, (scan.body as { id: number }).id]).toEqual([
          200,
          id,
        ]);
        return token;
      }),
    );
    const locTokens = await Promise.all(
      [room.bin.id, loc2.id].map(async (id) => {
        const res = await room.api.get(`/api/admin/stock-locations/${id}`);
        const token = (res.body as { location: { scan_token: string } })
          .location.scan_token;
        expect(v.safeParse(StockScanTokenSchema, token).success).toBe(true);
        const scan = await room.api.get(
          `/api/admin/warehouse/scan?q=${encodeURIComponent(`whl:${token}`)}`,
        );
        expect([scan.status, (scan.body as { id: number }).id]).toEqual([
          200,
          id,
        ]);
        return token;
      }),
    );
    expect(new Set([...itemTokens, ...locTokens]).size).toBe(4);

    // Partial unique indexes serve parameterized QR scan lookups when guarded by scan_token_index <> ''.
    expect(
      (
        await queryPlanDetails(
          "SELECT id FROM stock_items WHERE scan_token_index = ? AND scan_token_index <> '' LIMIT 1",
          ["probe"],
        )
      ).join(" "),
    ).toContain("USING COVERING INDEX idx_stock_items_scan_token");
    expect(
      (
        await queryPlanDetails(
          "SELECT id FROM stock_locations WHERE scan_token_index = ? AND scan_token_index <> '' LIMIT 1",
          ["probe"],
        )
      ).join(" "),
    ).toContain("USING COVERING INDEX idx_stock_locations_scan_token");
  });
});
