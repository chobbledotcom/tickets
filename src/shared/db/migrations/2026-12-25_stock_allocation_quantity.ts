import { schemaMigration } from "./define.ts";

export default schemaMigration(
  "2026-12-25_stock_allocation_quantity",
  "Store the quantity of each stock reservation.",
  { columns: { stock_allocations: ["quantity"] } },
);
