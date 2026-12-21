// test-groups: run-alone
import { describeLinkEvidence } from "#test/scripts/verify-models/stock-command-evidence.ts";

/* jscpd:ignore-start -- static data, not code */
const kit = { action: "kit", booking: 1, requested: 2 };
const short = { ...kit, beforeLeadB: 1 };
const fits = { ...kit, beforeLampVersion: 1, beforeLeadVersion: 3 };
const full = { action: "kit", booking: 2, requested: 1 };
const over = { action: "lamp", booking: 2, requested: 2 };
const cancel = { action: "cancelLamp", booking: 1, requested: 2 };
const transfer = {
  action: "transfer",
  beforeHeld: 2,
  booking: 1,
  requested: 2,
};
const spec = {
  controls: [
    [fits, { afterLeadA: 0, afterLeadVersion: 3, afterRows: 2 }],
    [
      short,
      { afterLampA: 2, afterLampVersion: 2, afterRows: 2, outcome: "written" },
    ],
    [full, { afterLampB: 1, afterLampVersion: 3, afterRows: 4 }],
    [fits, { afterLeadA: 2 }],
    [
      over,
      { afterLampB: 2, afterLampVersion: 3, afterRows: 4, outcome: "written" },
    ],
    [fits, { afterLampStock: 1 }],
    [cancel, { afterLampB: 0 }],
    [{ ...transfer, outcome: "refused" }, { afterHeld: 0 }],
    [{ ...transfer, outcome: "written" }, { afterHeld: 2 }],
    [{ action: "lead" }, { beforeLeadB: -1 }],
  ],
  examples: [
    { action: "lead", afterLeadB: 1, afterRows: 1, booking: 2 },
    { ...short, beforeLampA: 0, outcome: "refused" },
    { action: "cancelLead", afterCancelled: 1, afterLeadB: 0, booking: 2 },
    { ...fits, afterLampA: 2, afterLeadA: 4, afterRows: 3, outcome: "written" },
    { ...full, beforeLampA: 2, beforeLeadA: 4, outcome: "refused" },
    { ...over, beforeLampA: 2, outcome: "refused" },
    {
      action: "lamp",
      afterLampA: 2,
      afterLampB: 1,
      afterLeadA: 4,
      afterRows: 4,
    },
    {
      ...cancel,
      afterCancelled: 3,
      afterLampA: 0,
      afterLampB: 1,
      afterLeadA: 4,
    },
    { action: "cancelLead", afterCancelled: 7, afterLeadA: 0, booking: 1 },
    { action: "hold", afterHeld: 2, afterLampB: 1 },
    {
      ...transfer,
      afterHeld: 2,
      afterLampA: 0,
      beforeLeadA: 4,
      outcome: "refused",
    },
    {
      ...transfer,
      afterHeld: 0,
      afterLampA: 2,
      afterLeadA: 4,
      outcome: "written",
    },
    { ...cancel, afterCancelled: 9, afterHeld: 0 },
    { ...kit, afterLampA: 2, afterLampB: 1, afterLeadA: 4, afterRows: 8 },
  ],
  factSet: "CommandFacts",
  initial: [true, 0, 0, 0, 0, 3, 1, 0, 0, 4, 1, 0],
  keys: [
    "Available",
    "Cancelled",
    "Held",
    "LampA",
    "LampB",
    "LampStock",
    "LampVersion",
    "LeadA",
    "LeadB",
    "LeadStock",
    "LeadVersion",
    "Rows",
  ],
  module: "StockKitReservations",
  outcomes: {
    cancelLamp: ["written"],
    cancelLead: ["written"],
    hold: ["written"],
    kit: ["written", "refused"],
    lamp: ["written", "refused"],
    lead: ["written"],
    transfer: ["refused", "written"],
  },
} as const;
/* jscpd:ignore-end */

describeLinkEvidence("batch and kit reservations", spec);
