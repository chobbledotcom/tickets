// test-groups: run-alone
import { describeLinkEvidence } from "./stock-command-evidence.ts";

/* jscpd:ignore-start -- static data, not code */
const outcomes = {
  cancelA2: ["written"],
  captureStaleA1: ["written"],
  checkoutA1: ["written"],
  deleteA1: ["PaymentRowsBusyError"],
  disableWarehouse: ["refused", "written"],
  editA1Date: ["stock_allocated"],
  editA1QtyUp: ["written"],
  editDuration2: ["refused", "written"],
  enableWarehouse: ["written"],
  mergeA1IntoA2: ["PaymentRowsBusyError", "written"],
  replaceA1Line: ["written"],
  retryReviewedAssign: ["replayed"],
  returnA1: ["written"],
  reviewedAssign: ["warehouse_disabled", "written"],
  staleDateEdit: ["stale"],
  staleQtyEdit: ["stale"],
  staleRemoveLine: ["stale"],
  staleReviewedAssign: ["order_changed"],
};

const controls = [
  [
    { action: "staleQtyEdit", outcome: "stale" },
    { afterA1Qty: 1, outcome: "written" },
  ],
  [
    { action: "staleReviewedAssign", outcome: "order_changed" },
    { afterA1Alloc: "reserved", afterAllocOwner: 1, outcome: "written" },
  ],
  [
    { action: "editDuration2", outcome: "refused" },
    { afterA1Days: 2, afterDuration: 2, outcome: "written" },
  ],
  [
    { action: "staleDateEdit", outcome: "stale" },
    { afterA1Days: 1, outcome: "written" },
  ],
  [
    { action: "deleteA1", outcome: "PaymentRowsBusyError" },
    {
      afterA1Days: 0,
      afterA1Exists: false,
      afterA1Qty: 0,
      afterOrphanAllocs: 1,
      outcome: "written",
    },
  ],
  [
    { action: "mergeA1IntoA2", outcome: "written" },
    { afterAllocOwner: 1, afterOrphanAllocs: 1 },
  ],
  [
    { action: "reviewedAssign", outcome: "warehouse_disabled" },
    { afterA1Alloc: "reserved", afterAllocOwner: 1, outcome: "written" },
  ],
  [
    { action: "captureStaleA1", beforeOrphanAllocs: 0 },
    { beforeOrphanAllocs: 1 },
  ],
] as const;

const examples = [
  {
    action: "staleQtyEdit",
    afterA1Days: 1,
    afterA1Qty: 2,
    beforeStaleDays: 1,
    beforeStaleQty: 1,
    outcome: "stale",
  },
  {
    action: "staleReviewedAssign",
    afterA1Alloc: "none",
    beforeStaleQty: 1,
    outcome: "order_changed",
  },
  {
    action: "reviewedAssign",
    afterA1Alloc: "reserved",
    afterAllocOwner: 1,
    outcome: "written",
  },
  {
    action: "retryReviewedAssign",
    afterA1Alloc: "reserved",
    outcome: "replayed",
  },
  {
    action: "editDuration2",
    afterA1Days: 1,
    afterDuration: 1,
    beforeA1Alloc: "reserved",
    outcome: "refused",
  },
  {
    action: "editA1Date",
    beforeA1Alloc: "reserved",
    outcome: "stock_allocated",
  },
  {
    action: "deleteA1",
    afterA1Exists: true,
    beforeA1Alloc: "reserved",
    outcome: "PaymentRowsBusyError",
  },
  {
    action: "editDuration2",
    afterA1Days: 2,
    afterDuration: 2,
    beforeA1Alloc: "returned",
    outcome: "written",
  },
  {
    action: "staleDateEdit",
    afterA1Days: 2,
    beforeStaleDays: 1,
    outcome: "stale",
  },
  {
    action: "staleRemoveLine",
    afterA1Exists: true,
    beforeStaleDays: 1,
    outcome: "stale",
  },
  {
    action: "replaceA1Line",
    afterA1Alloc: "none",
    afterAllocOwner: 0,
    afterOrphanAllocs: 0,
    beforeA1Alloc: "returned",
    outcome: "written",
  },
  {
    action: "disableWarehouse",
    afterWarehouseOn: true,
    beforeA1Alloc: "reserved",
    outcome: "refused",
  },
  {
    action: "disableWarehouse",
    afterWarehouseOn: false,
    beforeA1Alloc: "none",
    outcome: "written",
  },
  {
    action: "reviewedAssign",
    afterA1Alloc: "none",
    beforeWarehouseOn: false,
    outcome: "warehouse_disabled",
  },
  {
    action: "mergeA1IntoA2",
    afterA1Exists: false,
    afterAllocOwner: 2,
    afterOrphanAllocs: 0,
    beforeA1Alloc: "returned",
    outcome: "written",
  },
];
/* jscpd:ignore-end */

describeLinkEvidence("stock booking guards", {
  controls,
  examples,
  factSet: "GuardFacts",
  initial: ["none", 1, true, 1, "reserved", 0, 1, 0, 0, 0, true],
  keys: [
    "A1Alloc",
    "A1Days",
    "A1Exists",
    "A1Qty",
    "A2Alloc",
    "AllocOwner",
    "Duration",
    "OrphanAllocs",
    "StaleDays",
    "StaleQty",
    "WarehouseOn",
  ],
  module: "StockBookingGuards",
  outcomes,
});
