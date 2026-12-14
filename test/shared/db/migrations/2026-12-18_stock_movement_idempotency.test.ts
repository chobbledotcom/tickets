import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { addItem, itemBody, stockRoom } from "#test/blackbox/stock/items.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { runUpgradeFromRelease } from "#test-utils/migrations.ts";
import { rawDbClient, runWrite } from "#test-utils/raw-db.ts";

const PREVIOUS_RELEASE = "Add permanent QR scan tokens to stock records";
const MIGRATION_ID = "2026-12-18_stock_movement_idempotency";

describeWithEnv(
  "db > migrations > stock movement idempotency",
  { db: true },
  () => {
    it("adds idempotency_key + partial unique index, stays idempotent, allows multiple NULLs, and rejects duplicate keys", async () => {
      const room = await stockRoom();
      const item = await addItem(room.api, itemBody(room, { sku: "IDEM-1" }));

      // Simulate a pre-migration database without the column or index.
      await runWrite(sql`DROP INDEX IF EXISTS idx_stock_movements_idempotency`);
      await runWrite(
        sql`ALTER TABLE stock_movements DROP COLUMN idempotency_key`,
      );

      await runUpgradeFromRelease(PREVIOUS_RELEASE, MIGRATION_ID);

      // Re-running is idempotent.
      await runUpgradeFromRelease(PREVIOUS_RELEASE, MIGRATION_ID);

      // Multiple NULL idempotency keys are allowed (pre-existing / non-idempotent rows).
      await runWrite(
        sql`INSERT INTO stock_movements (created, stock_item_id, kind, to_status, to_location_id, idempotency_key)
            VALUES ('2026-12-18T00:00:00Z', ${item.id}, 'receive', 'available', ${room.bin.id}, NULL)`,
      );
      await runWrite(
        sql`INSERT INTO stock_movements (created, stock_item_id, kind, to_status, to_location_id, idempotency_key)
            VALUES ('2026-12-18T00:00:01Z', ${item.id}, 'receive', 'available', ${room.bin.id}, NULL)`,
      );

      // Duplicate non-null idempotency_key is rejected by the partial unique index.
      await runWrite(
        sql`INSERT INTO stock_movements (created, stock_item_id, kind, to_status, to_location_id, idempotency_key)
            VALUES ('2026-12-18T00:00:02Z', ${item.id}, 'receive', 'available', ${room.bin.id}, 'idem-unique-1')`,
      );
      await expect(
        runWrite(
          sql`INSERT INTO stock_movements (created, stock_item_id, kind, to_status, to_location_id, idempotency_key)
              VALUES ('2026-12-18T00:00:03Z', ${item.id}, 'receive', 'available', ${room.bin.id}, 'idem-unique-1')`,
        ),
      ).rejects.toThrow();

      // Lookup by idempotency_key uses the partial unique index.
      const plan = await rawDbClient().execute({
        args: ["idem-unique-1"],
        sql: "EXPLAIN QUERY PLAN SELECT id FROM stock_movements WHERE idempotency_key = ? AND idempotency_key IS NOT NULL LIMIT 1",
      });
      expect(
        plan.rows.map((row) => String(row.detail ?? "")).join(" "),
      ).toContain("idx_stock_movements_idempotency");
    });
  },
);
