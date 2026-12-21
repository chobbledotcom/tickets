import { schemaMigration } from "./define.ts";
import { BOOKING_STOCK_TRIGGERS } from "./schema/booking-stock-triggers.ts";

export default schemaMigration(
  "2026-12-24_booking_stock",
  "Reserve stock items for bookings.",
  {
    indexes: [
      "idx_stock_allocations_item",
      "idx_stock_allocations_booking",
      "idx_stock_allocations_revision",
    ],
    newTables: ["stock_allocations"],
    triggers: BOOKING_STOCK_TRIGGERS.map(({ name }) => name),
  },
);
