import { beforeAfterFields } from "#scripts/verify-models/data.ts";
import {
  type AllocCommand,
  observeAllocations,
} from "#scripts/verify-models/stock/allocations-observed.ts";
import {
  patchedTrailModel,
  writtenPatch,
} from "#scripts/verify-models/stock/link-model.ts";

/* jscpd:ignore-start -- static model data declaration */
const fields = {
  ...beforeAfterFields({
    B1: "Str",
    B1b: "Str",
    B2: "Str",
    B3: "Str",
    BinPath: "Str",
    BulkQty: "Int",
    BulkStatus: "Str",
    KeyInit: "Str",
    MoveReceipt: "Str",
    PlanKey: "Str",
    Reviewed: "Str",
    TransferKey: "Str",
    U1: "Str",
    U2: "Str",
    U3: "Str",
    UnitLoc: "Str",
    UnitMovements: "Int",
    UnitStatus: "Str",
  }),
  action: "Str",
  expectedPath: "Str",
  item: "Int",
  outcome: "Str",
  slot: "Int",
} as const;

const failedKitTransferCommand: AllocCommand = ["transferHoldFailKit", 1, 1];
const overlapCommand: AllocCommand = ["reserve", 1, 2];
const earlyCheckoutCommand: AllocCommand = ["checkOut", 1, 3];
const doubleCheckoutCommand: AllocCommand = ["checkOut", 1, 3];
const bulkLostCommand: AllocCommand = ["markLost", 2, 1];
const staleMarkLostCommand: AllocCommand = ["staleMarkLost", 2, 1];
const replaySpoofCommand: AllocCommand = ["replayCheckedOut", 1, 1];
const bulkMaintReserveCommand: AllocCommand = ["reserve", 2, 1];
const replayMoveCommand: AllocCommand = ["replayMove", 1, 0];
const staleReturnCommand: AllocCommand = [
  "returnReviewed",
  1,
  1,
  "SITE/SHELF/B2",
];
const replayAtSameBin: AllocCommand = ["replayMove", 1, 0];
const replayTransferCommand: AllocCommand = ["replayTransfer", 1, 1];
const replayAfterCancel: AllocCommand = ["replayReviewed", 1, 1];
const replayPlanCommand: AllocCommand = ["replayPlan", 2, 0];

/** Reachable manual-hold, transfer, weekend-planning, replay, maintenance,
 *  scanner-move receipt, and handover trail across unit and bulk items. */
const trail: readonly AllocCommand[] = [
  ["manualCheckout", 1, 0],
  ["checkoutNow", 1, 1],
  ["manualCheckIn", 1, 0],
  ["moveKey", 1, 0],
  ["checkoutNow", 1, 1],
  ["moveShelf", 1, 0],
  replayAtSameBin,
  staleReturnCommand,
  ["returnReviewed", 1, 1, "DEPOT/SHELF/B2"],
  ["moveLater", 1, 0],
  replayMoveCommand,
  ["replayMoveConflict", 1, 0],
  ["transferHold", 1, 1],
  ["manualReserve", 1, 0],
  ["reserve", 1, 1],
  ["reserveReviewed", 1, 1],
  ["checkoutNow", 1, 1],
  failedKitTransferCommand,
  ["transferHoldKey", 1, 1],
  ["manualRelease", 1, 0],
  ["transferHold", 1, 3],
  ["cancelAlloc", 1, 1],
  replayTransferCommand,
  ["reserveReviewed", 1, 1],
  ["returnReviewed", 1, 1, "SITE/SHELF/B2"],
  ["cancelAlloc", 1, 1],
  replayAfterCancel,
  ["manualReserve", 1, 0],
  ["transferHold", 1, 1],
  ["cancelAlloc", 1, 1],
  ["approvePlan", 2, 0],
  ["cancelAlloc", 2, 1],
  replayPlanCommand,
  ["cancelAlloc", 2, 2],
  ["cancelAlloc", 2, 3],
  ["manualReserve", 2, 0],
  ["manualRelease", 2, 0],
  ["reserveKey", 1, 1],
  overlapCommand,
  ["checkoutNow", 1, 3],
  ["reserve", 1, 3],
  earlyCheckoutCommand,
  ["startMaint", 1, 0],
  ["reserve", 1, 2],
  ["checkoutNow", 1, 2],
  ["checkOut", 1, 1],
  ["finishMaint", 1, 0],
  ["checkOut", 1, 1],
  replaySpoofCommand,
  ["replayReserved", 1, 1],
  ["startMaint", 1, 0],
  doubleCheckoutCommand,
  ["checkoutNow", 1, 3],
  ["returnAlloc", 1, 1],
  ["checkoutNow", 1, 2],
  ["checkOut", 1, 3],
  ["reserve", 1, 1],
  ["cancelAlloc", 1, 3],
  ["returnAlloc", 1, 3],
  ["checkoutNow", 1, 2],
  ["markLost", 1, 2],
  ["startMaint", 2, 0],
  bulkMaintReserveCommand,
  ["checkoutNow", 2, 1],
  ["finishMaint", 2, 0],
  ["checkoutNow", 2, 1],
  ["reserve", 2, 1],
  ["cancelAlloc", 2, 1],
  ["startMaint", 2, 0],
  ["reserve", 2, 2],
  ["reserve", 2, 3],
  ["checkOut", 2, 2],
  ["checkOut", 2, 3],
  ["checkoutNow", 2, 3],
  bulkLostCommand,
  staleMarkLostCommand,
  ["returnAfterLost", 2, 1],
  ["returnAlloc", 2, 2],
  ["cancelAlloc", 2, 3],
  ["reserve", 2, 1],
  ["reserve", 2, 2],
  ["reserve", 2, 3],
  ["checkOut", 2, 3],
  ["cancelAlloc", 2, 3],
  ["returnAlloc", 2, 1],
  ["cancelAlloc", 2, 1],
  ["manualReserve", 2, 0],
  ["reserve", 2, 3],
  ["transferHold", 2, 3],
  ["manualReserve", 2, 0],
  ["cancelAlloc", 2, 3],
];
const patches = {
  bulkMaintBypass: writtenPatch(bulkMaintReserveCommand, {
    afterB1: "reserved",
  }),
  changeReplayReceipt: [
    replayMoveCommand,
    { outcome: "replayed_b2_SITE/SHELF/B2_m0_p0_s_now_SITE/B3" },
  ] as const,
  doubleCheckout: writtenPatch(doubleCheckoutCommand, {
    afterU3: "checked_out",
  }),
  duplicateDebit: writtenPatch(staleMarkLostCommand, {
    afterBulkQty: 0,
  }),
  earlyCheckoutAllowed: writtenPatch(earlyCheckoutCommand, {
    afterU3: "checked_out",
    afterUnitStatus: "checked_out",
  }),
  lostNoDecrement: [bulkLostCommand, { afterBulkQty: 2 }] as const,
  overlapAllowed: writtenPatch(overlapCommand, { afterU2: "reserved" }),
  releaseBeforeFailedTransfer: [
    failedKitTransferCommand,
    { afterUnitStatus: "available" },
  ] as const,
  repeatMovement: [replayAtSameBin, { afterUnitMovements: 6 }] as const,
  replayAsReserved: [
    replayAfterCancel,
    { outcome: "replayed_reserved_reserved" },
  ] as const,
  replayStatusSpoof: [replaySpoofCommand, { outcome: "replayed" }] as const,
  replayTransferAsReserved: [
    replayTransferCommand,
    { outcome: "replayed_transferred_reserved" },
  ] as const,
  reportEndedPlanClaim: [
    replayPlanCommand,
    { outcome: "replayed_plan_reserved:3" },
  ] as const,
  returnToChangedPath: writtenPatch(staleReturnCommand, {
    afterU1: "none",
    afterUnitMovements: 6,
    afterUnitStatus: "available",
  }),
};
/* jscpd:ignore-end */

export const stockAllocationsModel = patchedTrailModel(
  "StockAllocationsData",
  "AllocFacts",
  {
    fields,
    initialFault: { beforeBulkQty: 3 },
    observe: observeAllocations,
    patches,
    trail,
  },
);
