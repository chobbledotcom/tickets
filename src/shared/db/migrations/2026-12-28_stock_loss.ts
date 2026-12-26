import { bareSchemaMigration } from "./define.ts";

export default bareSchemaMigration(
  "2026-12-28_stock_loss",
  "Mark checked-out stock as lost.",
  ({ recreateTable }) =>
    recreateTable("stock_allocations", { preserveSequence: true }),
);
