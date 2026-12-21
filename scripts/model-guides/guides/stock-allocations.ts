import type { ModelGuide } from "#scripts/model-guides/types.ts";

/* jscpd:ignore-start -- static data, not code */
const writes = "src/shared/db/stock/reservation-command.ts";
export const stockAllocations: ModelGuide = {
  badOutcome:
    "Two bookings get the same tent. Or a checkout takes the tent from the first booking.",
  cast: [
    { meaning: "One tent with its own stock record.", term: "unit" },
    {
      meaning:
        "The booking with the reservation. Zero means that the tent is free.",
      term: "owner",
    },
    { meaning: "The item revision that a form must match.", term: "version" },
  ],
  claim: "One booking can reserve the tent. Only that booking can release it.",
  limits: [
    "One unit, two bookings and no dates. Other tests cover date ranges and permissions.",
    "The commands run one at a time. The model does not prove database locks or eventual release.",
    "The checkout attempt has a reserved unit. The example does not cover handover.",
  ],
  module: "StockAllocations",
  safety:
    "A reservation keeps the tent on hand. A refusal leaves the booking and the tent intact.",
  steps: [
    {
      code: [
        { path: writes, symbol: "reviewedUnit" },
        {
          path: "scripts/verify-models/stock-allocations.ts",
          symbol: "stockAllocationModel",
        },
      ],
      rules: ["ClaimCount", "Init", "Sources"],
      title: "Reserve a tent",
      values: [
        { name: "owner", value: "0" },
        { name: "version", value: "1" },
      ],
      what: "The tent is free. The first booking gets it. The item now has version two.",
    },
    {
      code: [
        {
          path: "src/shared/db/migrations/schema/booking-stock-triggers.ts",
          symbol: "BOOKING_STOCK_TRIGGERS",
        },
        { path: "src/shared/db/stock/items.ts", symbol: "transitionStockItem" },
      ],
      rules: ["Allowed", "NextBooking"],
      title: "Protect the first booking",
      values: [{ name: "owner", value: "1" }],
      what: "The second booking cannot reserve or release the tent. Staff cannot check it out or remove the last ticket.",
    },
    {
      code: [{ path: writes, symbol: "changeReservation" }],
      rules: ["Observe", "Preserved", "Next", "Safety"],
      title: "Cancel and reserve again",
      values: [
        { name: "version", value: "3" },
        { name: "intact", value: "TRUE" },
      ],
      what: "Staff cancel the first reservation. The old form fails. A new form can reserve the tent for the second booking.",
    },
  ],
  title: "Keep a tent for one booking",
};
/* jscpd:ignore-end */
