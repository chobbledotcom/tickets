import { schemaMigration } from "./define.ts";

export default schemaMigration(
  "2026-12-18_stock_movement_idempotency",
  "Record an optional idempotency key on stock movements so scanner and API retries never apply twice",
  {
    columns: { stock_movements: ["idempotency_key"] },
    indexes: ["idx_stock_movements_idempotency"],
  },
);
