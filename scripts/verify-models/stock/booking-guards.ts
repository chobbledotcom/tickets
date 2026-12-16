import { beforeAfterFields } from "#scripts/verify-models/data.ts";
import {
  type GuardCommand,
  observeBookingGuards,
} from "#scripts/verify-models/stock/booking-guards-observed.ts";
import {
  linkTrailModel,
  writtenPatch,
} from "#scripts/verify-models/stock/link-model.ts";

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
    SameRow: "Bool",
    SameSlot: "Bool",
    StaleDays: "Int",
    StaleQty: "Int",
    WarehouseOn: "Bool",
  }),
  action: "Str",
  outcome: "Str",
} as const;

const staleQtySameStartCommand: GuardCommand = ["staleQtyEdit", 1];
const staleFormCommand: GuardCommand = ["staleReviewedAssign", 1];
const durationRefusedCommand: GuardCommand = ["editDuration2", 1];
const staleDateCommand: GuardCommand = ["staleDateEdit", 1];
const deleteRefusedCommand: GuardCommand = ["deleteA1", 1];
const assignWhileOffCommand: GuardCommand = ["reviewedAssign", 3];
const mergeCommitCommand: GuardCommand = ["mergeA1IntoA2", 2];
const validationErrorCommand: GuardCommand = ["validationError", 1];
const replacementEditCommand: GuardCommand = ["staleQtyEdit", 3];

/** Two-actor trail proving active allocations block schedule shifts, date
 *  shifts, deletes, merges, and disabling Warehouse; stale edits and stale
 *  reviewed forms fail closed on pinned quantity and end_at; retries replay
 *  once; an off Warehouse blocks new assignments; line replacement leaves zero
 *  orphans; and merge repoints returned allocations cleanly. */
const trail: readonly GuardCommand[] = [
  ["captureStaleA1", 1],
  ["editA1QtyUp", 1],
  validationErrorCommand,
  ["correctName", 1],
  staleQtySameStartCommand,
  staleFormCommand,
  ["reviewedAssign", 1],
  ["retryReviewedAssign", 1],
  ["disableWarehouse", 1],
  durationRefusedCommand,
  ["editA1Date", 1],
  deleteRefusedCommand,
  ["mergeA1IntoA2", 1],
  ["checkoutA1", 1],
  ["returnA1", 1],
  ["cancelA2", 1],
  ["captureStaleA1", 2],
  ["editDuration2", 2],
  ["staleQtyEdit", 2],
  staleDateCommand,
  ["staleRemoveLine", 1],
  ["replaceA1Line", 1],
  ["captureStaleA1", 3],
  ["reviewReplacement", 1],
  ["replaceSameSlot", 1],
  ["reviewReplacement", 2],
  replacementEditCommand,
  ["staleRemoveLine", 2],
  ["disableWarehouse", 2],
  assignWhileOffCommand,
  ["enableWarehouse", 1],
  ["reviewedAssign", 2],
  ["checkoutA1", 2],
  ["returnA1", 2],
  mergeCommitCommand,
];
const patches = {
  acceptStaleForm: writtenPatch(staleFormCommand, {
    afterA1Alloc: "reserved",
    afterAllocOwner: 1,
  }),
  activeDeleteBypass: writtenPatch(deleteRefusedCommand, {
    afterA1Days: 0,
    afterA1Exists: false,
    afterA1Qty: 0,
    afterOrphanAllocs: 1,
  }),
  allowHiddenAssignment: writtenPatch(assignWhileOffCommand, {
    afterA1Alloc: "reserved",
    afterAllocOwner: 1,
  }),
  changeReplacement: writtenPatch(replacementEditCommand, { afterA1Qty: 1 }),
  dropQuantityComparison: writtenPatch(staleQtySameStartCommand, {
    afterA1Qty: 1,
  }),
  listingEditBypass: writtenPatch(durationRefusedCommand, {
    afterA1Days: 2,
    afterDuration: 2,
  }),
  mergeOrphanAlloc: [
    mergeCommitCommand,
    { afterAllocOwner: 1, afterOrphanAllocs: 1 },
  ] as const,
  staleEditClobber: writtenPatch(staleDateCommand, {
    afterA1Days: 1,
  }),
};
/* jscpd:ignore-end */

export const stockBookingGuardsModel = linkTrailModel({
  factSet: "GuardFacts",
  fields,
  initialFault: { beforeOrphanAllocs: 1 },
  moduleName: "StockBookingGuardsData",
  observe: observeBookingGuards,
  patches,
  trail,
  victims: { advanceReview: validationErrorCommand },
});
