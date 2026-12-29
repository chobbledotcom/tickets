import { bareSchemaMigration } from "./define.ts";

export default bareSchemaMigration(
  "2026-12-27_stock_handover",
  "Check out and return reserved stock units.",
  // A stale cancellation must not match a new reservation for the same booking.
  ({ recreateTable }) =>
    recreateTable("stock_allocations", { preserveSequence: true }),
);
