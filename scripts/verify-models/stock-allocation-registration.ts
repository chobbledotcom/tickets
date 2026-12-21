import { trailModelFrom } from "#scripts/verify-models/spec.ts";

/* jscpd:ignore-start -- static data, not code */
const model = {
  context: [
    "verification/ModelRules.tla",
    "scripts/verify-models/stock-allocations.ts",
    "scripts/verify-models/stock-fixtures.ts",
    "scripts/verify-models/stock-link-model.ts",
    "scripts/verify-models/subscriptions/environment.ts",
    "src/shared/db/migrations/schema/booking-stock-triggers.ts",
    "src/shared/db/stock/reservation-command.ts",
    "src/shared/db/stock/reservations.ts",
    "src/shared/db/stock/holds.ts",
    "src/shared/db/stock/items.ts",
    "src/shared/stock/machines.ts",
  ],
  controls: [
    ["a cancellation for another booking", "step", "wrongOwner"],
    ["two bookings with the same unit", "step", "double"],
    ["a booking that loses its last ticket", "step", "remove"],
    ["a checkout that takes a reserved unit", "step", "steal"],
    ["a replay after cancellation", "step", "stale"],
    ["a cancellation without a history row", "step", "lost"],
    ["a reservation that consumes the unit", "step", "debit"],
    ["two active claims at the start", "initial", "invalidBefore"],
  ],
  module: "StockAllocations",
} as const;
/* jscpd:ignore-end */

export const stockAllocationVerification = trailModelFrom(
  async () =>
    (await import("#scripts/verify-models/stock-allocations.ts"))
      .stockAllocationModel,
  model,
);
