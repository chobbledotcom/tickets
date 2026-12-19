import { schemaMigration } from "./define.ts";

export default schemaMigration(
  "2026-12-23_stock_allocations",
  "Add date-aware stock allocations for customer bookings.",
  {
    indexes: [
      "idx_stock_allocations_item",
      "idx_stock_allocations_booking",
      "idx_stock_allocations_active",
      "idx_stock_allocations_idempotency",
    ],
    newTables: ["stock_allocations"],
  },
);
