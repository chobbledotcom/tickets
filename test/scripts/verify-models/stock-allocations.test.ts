// test-groups: run-alone
import { describeLinkEvidence } from "./stock-command-evidence.ts";

/* jscpd:ignore-start -- static data, not code */
const outcomes = {
  cancelAlloc: ["refused", "written"],
  checkOut: [
    "insufficient_quantity",
    "item_checked_out",
    "item_unavailable",
    "written",
  ],
  checkoutNow: [
    "date_conflict",
    "insufficient_quantity",
    "item_checked_out",
    "item_unavailable",
    "written",
  ],
  finishMaint: ["written"],
  markLost: ["written"],
  replayCheckedOut: ["idempotency_conflict"],
  replayReserved: ["replayed"],
  reserve: [
    "date_conflict",
    "insufficient_quantity",
    "item_unavailable",
    "written",
  ],
  reserveKey: ["written"],
  returnAlloc: ["refused", "written"],
  startMaint: ["has_active_allocations", "written"],
};

const controls = [
  [
    { action: "reserve", item: 1, outcome: "date_conflict", slot: 2 },
    { afterU2: "reserved", outcome: "written" },
  ],
  [
    { action: "checkOut", item: 1, outcome: "item_checked_out", slot: 3 },
    { afterU3: "checked_out", outcome: "written" },
  ],
  [
    { action: "markLost", item: 2, outcome: "written", slot: 1 },
    { afterBulkQty: 2 },
  ],
  [
    {
      action: "replayCheckedOut",
      item: 1,
      outcome: "idempotency_conflict",
      slot: 1,
    },
    { outcome: "replayed" },
  ],
  [
    { action: "reserve", item: 2, outcome: "item_unavailable", slot: 1 },
    { afterB1: "reserved", outcome: "written" },
  ],
  [
    { action: "reserveKey", beforeU1: "none", item: 1, slot: 1 },
    { beforeBulkQty: 3 },
  ],
] as const;

const examples = [
  {
    action: "reserveKey",
    afterKeyInit: "reserved",
    afterU1: "reserved",
    afterUnitStatus: "reserved",
    item: 1,
    outcome: "written",
    slot: 1,
  },
  {
    action: "replayCheckedOut",
    beforeKeyInit: "reserved",
    beforeU1: "checked_out",
    item: 1,
    outcome: "idempotency_conflict",
    slot: 1,
  },
  {
    action: "replayReserved",
    beforeKeyInit: "reserved",
    beforeU1: "checked_out",
    item: 1,
    outcome: "replayed",
    slot: 1,
  },
  {
    action: "reserve",
    afterU3: "reserved",
    beforeU1: "reserved",
    item: 1,
    outcome: "written",
    slot: 3,
  },
  {
    action: "finishMaint",
    afterUnitStatus: "reserved",
    beforeUnitStatus: "maintenance",
    item: 1,
    outcome: "written",
    slot: 0,
  },
  {
    action: "startMaint",
    afterBulkStatus: "maintenance",
    beforeBulkStatus: "available",
    item: 2,
    outcome: "written",
    slot: 0,
  },
  {
    action: "reserve",
    beforeBulkStatus: "maintenance",
    item: 2,
    outcome: "item_unavailable",
    slot: 1,
  },
  {
    action: "markLost",
    afterU2: "none",
    afterUnitStatus: "missing",
    item: 1,
    outcome: "written",
    slot: 2,
  },
  {
    action: "markLost",
    afterB1: "none",
    afterBulkQty: 1,
    beforeBulkQty: 2,
    item: 2,
    outcome: "written",
    slot: 1,
  },
  {
    action: "reserve",
    beforeB1: "reserved",
    beforeBulkQty: 1,
    item: 2,
    outcome: "insufficient_quantity",
    slot: 2,
  },
];
/* jscpd:ignore-end */

describeLinkEvidence("stock allocation", {
  controls,
  examples,
  factSet: "AllocFacts",
  initial: [
    "none",
    "none",
    "none",
    2,
    "available",
    "none",
    "none",
    "none",
    "none",
    "available",
  ],
  keys: [
    "B1",
    "B2",
    "B3",
    "BulkQty",
    "BulkStatus",
    "KeyInit",
    "U1",
    "U2",
    "U3",
    "UnitStatus",
  ],
  module: "StockAllocations",
  outcomes,
});
