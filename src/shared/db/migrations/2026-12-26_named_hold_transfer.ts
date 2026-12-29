import { TRANSFERRED_HOLD_DELETE } from "./schema/booking-stock-triggers.ts";
import type { MigrationBuilder } from "./types.ts";

export default ((context) =>
  context.additive({
    description: "Link each transferred hold to its stock reservation.",
    id: "2026-12-26_named_hold_transfer",
    requires: {
      columns: { stock_holds: ["allocation_id"] },
      indexes: ["idx_stock_holds_allocation"],
      triggers: [TRANSFERRED_HOLD_DELETE.name],
    },
    up: async () => {
      // Only a rebuild can replace the old outcome check.
      await context.recreateTable("stock_holds");
      await context.syncTriggers();
    },
  })) satisfies MigrationBuilder;
