import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import {
  addItem,
  changeItem,
  itemBody,
  itemRefusal,
  listedItems,
  savedItem,
  stockRoom,
} from "#test/blackbox/stock-items.ts";
import { refusalOf } from "#test/blackbox/stock-locations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { runUpgradeFromRelease } from "#test-utils/migrations.ts";
import { rawDbClient } from "#test-utils/raw-db.ts";

describeWithEnv(
  "stock on a database with the old listing rule",
  { db: true },
  () => {
    it("keeps the item and its unique SKU when the listing becomes optional", async () => {
      const room = await stockRoom();
      const tent = await addItem(room.api, itemBody(room));
      await rawDbClient().execute(sql`
      ALTER TABLE stock_items ADD COLUMN old_listing_rule INTEGER
      CHECK (item_kind <> 'primary' OR listing_id IS NOT NULL)
    `);
      await runUpgradeFromRelease(
        "Add the stock that the warehouse holds.",
        "2026-12-10_optional_stock_listing",
      );
      const saved = savedItem(
        await changeItem(room.api, tent.id, {
          listing_id: null,
          revision: tent.revision,
        }),
      );
      expect(saved).toEqual({
        ...tent,
        listing_id: null,
        revision: tent.revision + 1,
      });
      expect(
        refusalOf(
          await room.api.post("/api/admin/stock-items", itemBody(room)),
        ),
      ).toEqual(itemRefusal("sku_taken"));
      expect(await listedItems(room.api)).toEqual([saved]);
    });
  },
);
