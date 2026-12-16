import { schemaMigration } from "./define.ts";

export default schemaMigration(
  "2026-12-20_stock_movement_receipt",
  "Store an optional sealed move receipt on keyed stock movements so scanner retries return the original outcome",
  {
    columns: { stock_movements: ["receipt_json"] },
  },
);
