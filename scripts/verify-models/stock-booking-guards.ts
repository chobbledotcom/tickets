import { beforeAfterFields } from "#scripts/verify-models/data.ts";
import {
  type GuardCommand,
  observeBookingGuards,
} from "#scripts/verify-models/stock-booking-guards-observed.ts";
import { patchedTrailModel } from "#scripts/verify-models/stock-link-model.ts";

/* jscpd:ignore-start -- static model data declaration */
const fields = {
  ...beforeAfterFields({
    A1Alloc: "Str",
    A1Days: "Int",
    A1Exists: "Bool",
    A1Qty: "Int",
    A2Alloc: "Str",
    AllocOwner: "Int",
    Duration: "Int",
    OrphanAllocs: "Int",
    StalePinned: "Bool",
  }),
  action: "Str",
  outcome: "Str",
} as const;

const durationRefusedCommand: GuardCommand = ["editDuration2", 1];
const staleDateCommand: GuardCommand = ["staleDateEdit", 1];
const deleteRefusedCommand: GuardCommand = ["deleteA1", 1];
const mergeCommitCommand: GuardCommand = ["mergeA1IntoA2", 2];

/** Two-actor trail proving active allocations block schedule shifts, date
 *  shifts, deletes, and merges, stale edits fail closed on end_at, and
 *  terminal allocations repoint cleanly on merge. */
const trail: readonly GuardCommand[] = [
  ["reserveA1", 1],
  durationRefusedCommand,
  ["editA1Date", 1],
  ["editA1QtyUp", 1],
  deleteRefusedCommand,
  ["mergeA1IntoA2", 1],
  ["checkoutA1", 1],
  ["returnA1", 1],
  ["cancelA2", 1],
  ["captureStaleA1", 1],
  ["editDuration2", 2],
  ["staleQtyEdit", 1],
  staleDateCommand,
  mergeCommitCommand,
];
/* jscpd:ignore-end */

export const stockBookingGuardsModel = patchedTrailModel(
  "StockBookingGuardsData",
  "GuardFacts",
  {
    fields,
    initialFault: { beforeOrphanAllocs: 1 },
    observe: observeBookingGuards,
    patches: {
      activeDeleteBypass: [
        deleteRefusedCommand,
        {
          afterA1Days: 0,
          afterA1Exists: false,
          afterA1Qty: 0,
          afterOrphanAllocs: 1,
          outcome: "written",
        },
      ],
      listingEditBypass: [
        durationRefusedCommand,
        { afterA1Days: 2, afterDuration: 2, outcome: "written" },
      ],
      mergeOrphanAlloc: [
        mergeCommitCommand,
        { afterAllocOwner: 1, afterOrphanAllocs: 1 },
      ],
      staleEditClobber: [
        staleDateCommand,
        { afterA1Days: 1, outcome: "written" },
      ],
    },
    trail,
  },
);
