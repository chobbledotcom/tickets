import {
  type AllocCommand,
  observeAllocations,
} from "#scripts/verify-models/stock-allocations-observed.ts";
import {
  beforeAfterFields,
  linkTrailModel,
} from "#scripts/verify-models/stock-link-model.ts";

/* jscpd:ignore-start -- static model data declaration */
const fields = {
  ...beforeAfterFields({
    B1: "Str",
    B2: "Str",
    B3: "Str",
    BulkQty: "Int",
    U1: "Str",
    U2: "Str",
    U3: "Str",
    UnitStatus: "Str",
  }),
  action: "Str",
  item: "Int",
  outcome: "Str",
  slot: "Int",
} as const;

const overlapCommand: AllocCommand = ["reserve", 1, 2];
const doubleCheckoutCommand: AllocCommand = ["checkOut", 1, 3];
const bulkLostCommand: AllocCommand = ["markLost", 2, 1];

/** Reachable weekend-planning and handover trail across unit and bulk items. */
const trail: readonly AllocCommand[] = [
  ["reserve", 1, 1],
  overlapCommand,
  ["reserve", 1, 3],
  ["startMaint", 1, 0],
  ["checkOut", 1, 1],
  ["finishMaint", 1, 0],
  ["checkOut", 1, 1],
  ["startMaint", 1, 0],
  doubleCheckoutCommand,
  ["checkoutNow", 1, 3],
  ["returnAlloc", 1, 1],
  ["checkOut", 1, 3],
  ["returnAlloc", 1, 3],
  ["checkoutNow", 1, 2],
  ["markLost", 1, 2],
  ["reserve", 2, 1],
  ["reserve", 2, 2],
  ["reserve", 2, 3],
  ["checkOut", 2, 1],
  ["checkOut", 2, 2],
  ["checkOut", 2, 3],
  bulkLostCommand,
  ["returnAlloc", 2, 2],
  ["cancelAlloc", 2, 3],
  ["reserve", 2, 1],
  ["reserve", 2, 2],
  ["cancelAlloc", 2, 1],
];
/* jscpd:ignore-end */

export const stockAllocationsModel = linkTrailModel<
  AllocCommand,
  never,
  typeof fields,
  "doubleCheckout" | "lostNoDecrement" | "overlapAllowed"
>({
  factSet: "AllocFacts",
  fields,
  initialFault: { beforeBulkQty: 3 },
  moduleName: "StockAllocationsData",
  observe: observeAllocations,
  patches: {
    doubleCheckout: [
      doubleCheckoutCommand,
      { afterU3: "checked_out", outcome: "written" },
    ],
    lostNoDecrement: [bulkLostCommand, { afterBulkQty: 2 }],
    overlapAllowed: [
      overlapCommand,
      { afterU2: "reserved", outcome: "written" },
    ],
  },
  trail,
  victims: {},
});
