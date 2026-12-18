import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import {
  addItem,
  itemBody,
  PATH,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { addLocation } from "#test/blackbox/stock/locations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { runUpgradeFromRelease } from "#test-utils/migrations.ts";
import { rawDbClient, runWrite } from "#test-utils/raw-db.ts";

const PREVIOUS_RELEASE =
  "Add stock pools and date-aware booking stock allocations.";
const MIGRATION_ID = "2026-12-20_stock_movement_receipt";

describeWithEnv(
  "db > migrations > stock movement receipt",
  { db: true },
  () => {
    it("adds receipt_json, stays idempotent, seals fresh receipts, replays legacy rows as legacy_unknown, and faults on corrupt stored receipts", async () => {
      const room = await stockRoom();
      const bin2 = await addLocation(room.api, ["bin", "MR2"]);
      const bin3 = await addLocation(room.api, ["bin", "MR3"]);
      const item = await addItem(
        room.api,
        itemBody(room, { name: "Sealed Speaker", sku: "SEAL-SPK-1" }),
      );

      // Simulate a pre-migration database with an old keyed move row (no receipt_json column).
      await runWrite(sql`ALTER TABLE stock_movements DROP COLUMN receipt_json`);
      await runWrite(
        sql`INSERT INTO stock_movements (created, stock_item_id, kind, from_status, to_status, from_location_id, to_location_id, idempotency_key)
            VALUES ('2026-12-19T12:00:00Z', ${item.id}, 'move', 'available', 'available', ${room.bin.id}, ${bin2.id}, 'legacy-move-key-01')`,
      );
      await runWrite(
        sql`UPDATE stock_items SET location_id = ${bin3.id}, revision = 3 WHERE id = ${item.id}`,
      );

      await runUpgradeFromRelease(PREVIOUS_RELEASE, MIGRATION_ID);
      // Re-running is idempotent.
      await runUpgradeFromRelease(PREVIOUS_RELEASE, MIGRATION_ID);

      // Pre-receipt row replays explicitly as legacy_unknown (never fake empty accessory lists)
      // while reporting live location now (bin3).
      const legacyReplay = await room.api.post(`${PATH}/${item.id}/move`, {
        idempotency_key: "legacy-move-key-01",
        include_accessories: true,
        location_id: bin2.id,
        revision: 1,
      });
      expect(legacyReplay.status).toBe(200);
      const legacyBody = legacyReplay.body as Record<string, unknown>;
      expect(legacyBody.replayed).toBe(true);
      expect(legacyBody.receipt).toEqual({ kind: "legacy_unknown" });
      expect(legacyBody.current_location_path).toBe(bin3.path);
      expect("moved_accessories" in legacyBody).toBe(false);
      expect("skipped_accessories" in legacyBody).toBe(false);
      expect("partial_moves" in legacyBody).toBe(false);

      // Fresh keyed move seals receipt_json at rest (never plaintext SKU or path).
      const freshMove = await room.api.post(`${PATH}/${item.id}/move`, {
        idempotency_key: "fresh-sealed-key-01",
        location_id: bin2.id,
        revision: 3,
      });
      expect(freshMove.status).toBe(200);
      const stored = await rawDbClient().execute({
        args: ["fresh-sealed-key-01"],
        sql: "SELECT receipt_json FROM stock_movements WHERE idempotency_key = ? LIMIT 1",
      });
      const rawReceipt = String(stored.rows[0]?.receipt_json ?? "");
      expect(rawReceipt.startsWith("enc:")).toBe(true);
      expect(rawReceipt).not.toContain("SEAL-SPK-1");
      expect(rawReceipt).not.toContain(bin2.path);

      // Corrupted stored receipt_json fails loudly instead of silently answering legacy_unknown:
      // both malformed ciphertext and validly sealed non-JSON text throw faults.
      await runWrite(
        sql`UPDATE stock_movements SET receipt_json = 'not-valid-sealed-or-json' WHERE idempotency_key = 'fresh-sealed-key-01'`,
      );
      await expect(
        room.api.post(`${PATH}/${item.id}/move`, {
          idempotency_key: "fresh-sealed-key-01",
          location_id: bin2.id,
          revision: 3,
        }),
      ).rejects.toThrow("Invalid encrypted data format");

      await runWrite(
        sql`UPDATE stock_movements SET receipt_json = (SELECT sku FROM stock_items WHERE id = ${item.id}) WHERE idempotency_key = 'fresh-sealed-key-01'`,
      );
      await expect(
        room.api.post(`${PATH}/${item.id}/move`, {
          idempotency_key: "fresh-sealed-key-01",
          location_id: bin2.id,
          revision: 3,
        }),
      ).rejects.toThrow("Stored stock move receipt is not valid JSON");
    });
  },
);
