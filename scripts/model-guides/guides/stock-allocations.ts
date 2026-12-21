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
        { path: writes, symbol: "reservationKey" },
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

export const stockKitReservations: ModelGuide = {
  badOutcome:
    "A customer gets two lamps but only two of the four leads in the kit. Or a refusal still reserves the lamps.",
  cast: [
    {
      meaning: "One stock record for several units of the same item.",
      term: "batch",
    },
    { meaning: "One lamp and two required leads.", term: "kit" },
    {
      meaning:
        "Two bookings without dates. Both need stock until staff cancel their reservations.",
      term: "A and B",
    },
  ],
  claim:
    "A kit request reserves all the lamps and leads that it needs or none of them.",
  limits: [
    "The example has one hold, two batches and one required part. It has no nested kits or dates.",
    "The model checks how many units each booking has. It does not check each row ID.",
    "Commands run one at a time. The model does not prove database locks or recovery after a crash.",
  ],
  module: "StockKitReservations",
  safety:
    "The two bookings share the stock on hand. Each command changes only the quantities that it must change.",
  steps: [
    {
      code: [
        {
          path: "scripts/verify-models/stock-allocations.ts",
          symbol: "stockKitReservationModel",
        },
      ],
      rules: ["Before", "After", "Sources", "Init"],
      title: "Start with two batches",
      values: [
        { name: "lamps", value: "3" },
        { name: "leads", value: "4" },
      ],
      what: "Booking B reserves one lead. Booking A asks for two kits. There are enough lamps, but only three leads are free.",
    },
    {
      code: [{ path: writes, symbol: "reservationKey" }],
      rules: ["Lamps", "Leads", "Requested", "WithinStock"],
      title: "Check both parts of the request",
      values: [
        { name: "lamps requested", value: "2" },
        { name: "leads required", value: "4" },
      ],
      what: "The request fails. Staff cancel the lead for B. Now A can reserve both kits. B can reserve the last lamp alone.",
    },
    {
      code: [
        { path: writes, symbol: "changeReservation" },
        { path: writes, symbol: "reviewReservation" },
      ],
      rules: ["AllOrNone", "Observe", "Next", "Safety"],
      title: "Replace a hold with a reservation",
      values: [
        { name: "lamps for B", value: "1" },
        { name: "leads for A", value: "4" },
      ],
      what: "Staff cancel the lamps for A and hold them for the stage. The transfer fails until staff free the leads. A then gets both kits instead of the hold. Cancellation does not restore the hold.",
    },
  ],
  title: "Reserve a whole kit or one item",
};
/* jscpd:ignore-end */
