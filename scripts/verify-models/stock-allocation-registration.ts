import { trailModelFrom } from "#scripts/verify-models/spec.ts";

/* jscpd:ignore-start -- static data, not code */
const model = {
  context: [
    "verification/ModelRules.tla",
    "scripts/verify-models/stock-allocations.ts",
    "scripts/verify-models/stock-fixtures.ts",
    "scripts/verify-models/stock-link-model.ts",
    "scripts/verify-models/stock-listing-observed.ts",
    "scripts/verify-models/subscriptions/environment.ts",
    "src/shared/db/migrations/schema/booking-stock-triggers.ts",
    "src/shared/db/migrations/schema/tables-stock.ts",
    "src/shared/db/stock/booking-availability.ts",
    "src/shared/db/stock/hold-reads.ts",
    "scripts/verify-models/stock-reservation-commands.ts",
    "src/shared/db/stock/kit-reads.ts",
    "src/shared/db/stock/reservation-command.ts",
    "src/shared/db/stock/reservations.ts",
    "src/shared/db/stock/holds.ts",
    "src/shared/db/stock/items.ts",
    "src/shared/stock/booking-availability.ts",
    "src/shared/stock/holds.ts",
    "src/shared/stock/kit-counts.ts",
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

const kit = {
  context: model.context,
  controls: [
    ["a kit without its leads", "step", "omit"],
    ["a kit that lacks one lead", "step", "ignoreShortage"],
    ["a refusal that still reserves a lamp", "step", "partial"],
    ["one kit's leads for two lamps", "step", "unscaled"],
    ["a reservation over the batch limit", "step", "overflow"],
    ["a reservation that removes lamps from stock", "step", "debit"],
    ["a cancellation that also frees another booking's lamp", "step", "lost"],
    ["a short kit that loses its hold", "step", "droppedHold"],
    ["a transferred lamp that still has a hold", "step", "doubleClaim"],
    ["a negative quantity at the start", "initial", "invalidBefore"],
  ],
  module: "StockKitReservations",
} as const;
/* jscpd:ignore-end */

// The registry must not load the database before a model requests its facts.
const producer = () => import("#scripts/verify-models/stock-allocations.ts");

export const stockAllocationVerification = trailModelFrom(
  async () => (await producer()).stockAllocationModel,
  model,
);

export const stockKitReservationVerification = trailModelFrom(
  async () => (await producer()).stockKitReservationModel,
  kit,
);
