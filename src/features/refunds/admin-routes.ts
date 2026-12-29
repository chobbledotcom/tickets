/** Admin attendee refund routes. */
import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import { bulkRefundHandlers } from "./bulk.ts";
import { singleRefundHandlers } from "./single.ts";

export const adminHandlers = defineAdminRoutes({
  ...singleRefundHandlers,
  ...bulkRefundHandlers,
});
