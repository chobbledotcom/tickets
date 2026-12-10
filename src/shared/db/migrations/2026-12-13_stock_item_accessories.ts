/** The migration that adds the stock item accessories link table. */

import { schemaMigration } from "./define.ts";

export default schemaMigration(
  "2026-12-13_stock_item_accessories",
  "Link stock items as accessories in a kit. One accessory can belong to many parent items without cycles, with a required quantity per parent and at most one packed-inside parent.",
  {
    indexes: [
      "idx_stock_item_accessories_pair",
      "idx_stock_item_accessories_accessory",
      "idx_stock_item_accessories_packed",
    ],
    newTables: ["stock_item_accessories"],
  },
);
