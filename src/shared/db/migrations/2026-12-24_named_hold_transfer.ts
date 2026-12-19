import { bareSchemaMigration } from "./define.ts";

export default bareSchemaMigration(
  "2026-12-24_named_hold_transfer",
  "Record the stock allocation that a transferred hold became.",
  ({ recreateTable }) => recreateTable("stock_holds"),
);
