import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { addItem, itemBody, stockRoom } from "#test/blackbox/stock-items.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { indexExists, runUpgradeFromRelease } from "#test-utils/migrations.ts";
import { runWrite } from "#test-utils/raw-db.ts";

const PREVIOUS_RELEASE = "Record each move of a stock item.";
const MIGRATION_ID = "2026-12-13_stock_item_accessories";

describeWithEnv(
  "db > migrations > stock item accessories",
  { db: true },
  () => {
    it("adds stock_item_accessories with its CHECK rules and partial unique index", async () => {
      const room = await stockRoom();
      const parentA = await addItem(room.api, itemBody(room, { sku: "PA-1" }));
      const parentB = await addItem(room.api, itemBody(room, { sku: "PA-2" }));
      const cable = await addItem(
        room.api,
        itemBody(room, { quantity: 6, sku: "CBL-1", tracking_mode: "bulk" }),
      );

      await runWrite(sql`DROP TABLE stock_item_accessories`);
      await runUpgradeFromRelease(PREVIOUS_RELEASE, MIGRATION_ID);

      expect(await indexExists("idx_stock_item_accessories_pair")).toBe(true);
      expect(await indexExists("idx_stock_item_accessories_accessory")).toBe(
        true,
      );
      expect(await indexExists("idx_stock_item_accessories_packed")).toBe(true);

      // Valid packed link under parentA and non-packed shared link under parentB.
      await runWrite(
        sql`INSERT INTO stock_item_accessories (parent_item_id, accessory_item_id, quantity_required, packed_inside_parent, required_in_kit)
            VALUES (${parentA.id}, ${cable.id}, 2, 1, 1)`,
      );
      await runWrite(
        sql`INSERT INTO stock_item_accessories (parent_item_id, accessory_item_id, quantity_required, packed_inside_parent, required_in_kit)
            VALUES (${parentB.id}, ${cable.id}, 1, 0, 1)`,
      );

      const rejected = [
        sql`INSERT INTO stock_item_accessories (parent_item_id, accessory_item_id) VALUES (${parentA.id}, ${parentA.id})`,
        sql`INSERT INTO stock_item_accessories (parent_item_id, accessory_item_id, quantity_required) VALUES (${parentB.id}, ${parentA.id}, 0)`,
        sql`INSERT INTO stock_item_accessories (parent_item_id, accessory_item_id, packed_inside_parent) VALUES (${parentB.id}, ${parentA.id}, 2)`,
        sql`INSERT INTO stock_item_accessories (parent_item_id, accessory_item_id, required_in_kit) VALUES (${parentB.id}, ${parentA.id}, 2)`,
        sql`INSERT INTO stock_item_accessories (parent_item_id, accessory_item_id) VALUES (${parentA.id}, ${cable.id})`,
        sql`UPDATE stock_item_accessories SET packed_inside_parent = 1 WHERE parent_item_id = ${parentB.id} AND accessory_item_id = ${cable.id}`,
      ];
      for (const bad of rejected) {
        await expect(runWrite(bad)).rejects.toThrow();
      }
    });
  },
);
