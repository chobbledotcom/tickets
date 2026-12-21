// test-groups: run-alone
import { describeLinkEvidence } from "#test/scripts/verify-models/stock-command-evidence.ts";

/* jscpd:ignore-start -- static data, not code */
const initial = { action: "reserve", booking: 1 };
const wrong = { action: "cancel", beforeOwner: 1, booking: 2 };
const release = { action: "cancel", booking: 1 };
const compete = { action: "reserve", beforeOwner: 1, booking: 2 };
const zero = { action: "zero", beforeOwner: 1 };
const onHand = { afterQuantity: 1, afterStatus: "available" };
const spec = {
  controls: [
    [
      wrong,
      {
        afterActive: 0,
        afterCancelled: 1,
        afterOwner: 0,
        afterRevision: 3,
        outcome: "written",
      },
    ],
    [compete, { afterActive: 2, outcome: "written" }],
    [zero, { afterTickets: 0, outcome: "written" }],
    [
      { action: "checkout" },
      { afterStatus: "checked_out", outcome: "written" },
    ],
    [
      { action: "retry" },
      { afterActive: 1, afterOwner: 1, outcome: "written" },
    ],
    [release, { afterCancelled: 0 }],
    [initial, { afterQuantity: 0 }],
    [initial, { beforeActive: 2 }],
  ],
  examples: [
    { ...initial, ...onHand, afterActive: 1, afterOwner: 1, afterRevision: 2 },
    { ...wrong, outcome: "refused" },
    { ...compete, outcome: "refused" },
    { ...zero, outcome: "refused" },
    {
      ...release,
      ...onHand,
      afterActive: 0,
      afterCancelled: 1,
      afterRevision: 3,
    },
    {
      ...onHand,
      action: "reserve",
      afterOwner: 2,
      afterRevision: 4,
      booking: 2,
    },
    {
      ...onHand,
      action: "cancel",
      afterCancelled: 2,
      afterRevision: 5,
      booking: 2,
    },
    { ...onHand, action: "zero", afterOwner: 0, afterTickets: 0 },
  ],
  factSet: "CommandFacts",
  initial: [0, 0, 0, 1, 1, "available", 1],
  keys: [
    "Active",
    "Cancelled",
    "Owner",
    "Quantity",
    "Revision",
    "Status",
    "Tickets",
  ],
  module: "StockAllocations",
  outcomes: {
    cancel: ["written", "refused"],
    checkout: ["refused"],
    reserve: ["written", "refused"],
    retry: ["refused"],
    zero: ["written", "refused"],
  },
} as const;
/* jscpd:ignore-end */

describeLinkEvidence("stock reservations", spec);
