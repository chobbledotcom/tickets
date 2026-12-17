import { beforeAfterFields } from "#scripts/verify-models/data.ts";
import {
  type AllocCommand,
  observeAllocations,
} from "#scripts/verify-models/stock/allocations-observed.ts";
import {
  linkTrailModel,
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
    Day: "Str",
    FridayHold: "Str",
    Held: "Int",
    HoldLinks: "Bool",
    KeyInit: "Str",
    LossReview: "Str",
    MoveReceipt: "Str",
    Peg: "Str",
    PegStatus: "Str",
    PlanKey: "Str",
    Reviewed: "Str",
    Rows: "Int",
    SingleUnits: "Bool",
    SundayHold: "Str",
    TransferKey: "Str",
    U1: "Str",
    U2: "Str",
    U3: "Str",
    UnitHold: "Str",
    UnitLoc: "Str",
    UnitMovements: "Int",
    UnitStatus: "Str",
    WeekendHold: "Str",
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
const changedLoss: AllocCommand = ["markLost", 2, 1];
const wrongLoss: AllocCommand = ["wrongLoss", 1, 2];
const holdExpiry: AllocCommand = ["saturday", 2, 0];
const contestedChair: AllocCommand = ["holdSunday", 2, 0];
const approveHeld: AllocCommand = ["approvePlan", 2, 0];
const kitTransfer: AllocCommand = ["transferHoldKey", 1, 1];
const transferExpired: AllocCommand = ["transferExpired", 2, 3];
const overdueCheckout: AllocCommand = ["checkOut", 2, 3];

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
  ["holdUnit", 1, 0],
  ["reserve", 1, 1],
  ["reserveReviewed", 1, 1],
  ["checkoutNow", 1, 1],
  failedKitTransferCommand,
  ["restorePeg", 1, 0],
  kitTransfer,
  ["manualCheckout", 1, 0],
  ["releaseHold", 1, 0],
  ["transferHold", 1, 3],
  ["cancelAlloc", 1, 1],
  replayTransferCommand,
  ["reserveReviewed", 1, 1],
  ["returnReviewed", 1, 1, "SITE/SHELF/B2"],
  ["cancelAlloc", 1, 1],
  replayAfterCancel,
  ["holdWeekend", 2, 0],
  ["holdFriday", 2, 0],
  contestedChair,
  holdExpiry,
  ["holdFriday", 2, 0],
  transferExpired,
  approveHeld,
  ["releaseHold", 2, 0],
  ["approvePlan", 2, 0],
  ["cancelAlloc", 2, 1],
  replayPlanCommand,
  ["cancelAlloc", 2, 2],
  ["cancelAlloc", 2, 3],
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
  ["previewLoss", 1, 2],
  wrongLoss,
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
  ["previewLoss", 2, 1],
  ["reserve", 2, 3],
  ["checkOut", 2, 2],
  ["checkOut", 2, 3],
  ["checkoutNow", 2, 3],
  changedLoss,
  ["previewLoss", 2, 1],
  bulkLostCommand,
  staleMarkLostCommand,
  ["returnAfterLost", 2, 1],
  ["checkoutNow", 2, 3],
  ["returnAlloc", 2, 2],
  ["cancelAlloc", 2, 3],
  ["reserve", 2, 1],
  ["reserve", 2, 2],
  ["reserve", 2, 3],
  ["checkOut", 2, 3],
  ["cancelAlloc", 2, 3],
  ["returnAlloc", 2, 1],
  ["cancelAlloc", 2, 1],
  ["checkoutNow", 2, 1],
  ["reserve", 2, 3],
  ["sunday", 2, 0],
  overdueCheckout,
  ["returnAlloc", 2, 1],
  ["checkOut", 2, 3],
  ["returnAlloc", 2, 3],
  ["replayTransfer", 1, 1],
  ["holdSunday", 2, 0],
  ["reserve", 2, 3],
  ["transferHold", 2, 3],
  ["cancelAlloc", 2, 3],
];
const patches = {
  acceptExpired: writtenPatch(transferExpired, {
    afterB3: "reserved",
    afterFridayHold: "transferred",
  }),
  approveDespiteHold: writtenPatch(approveHeld, {
    afterB1: "reserved",
    afterB2: "reserved",
    afterB3: "reserved",
    afterPlanKey: "approved",
    afterRows: 7,
  }),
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
  forgetOtherHold: [
    holdExpiry,
    { afterHeld: 0, afterWeekendHold: "expired" },
  ] as const,
  holdLastChairTwice: writtenPatch(contestedChair, {
    afterHeld: 3,
    afterSundayHold: "open",
  }),
  ignoreLateLoan: writtenPatch(overdueCheckout, { afterB3: "checked_out" }),
  keepTransferredHold: [
    kitTransfer,
    { afterHeld: 1, afterUnitHold: "open" },
  ] as const,
  lostNoDecrement: [bulkLostCommand, { afterBulkQty: 2 }] as const,
  missingKit: [
    kitTransfer,
    { afterPeg: "none", afterPegStatus: "available", afterRows: 2 },
  ] as const,
  overlapAllowed: writtenPatch(overlapCommand, { afterU2: "reserved" }),
  repeatMovement: [replayAtSameBin, { afterUnitMovements: 6 }] as const,
  replayAsReserved: [
    replayAfterCancel,
    { outcome: "replayed_reserved_reserved" },
  ] as const,
  replayStatusSpoof: [replaySpoofCommand, { outcome: "replayed" }] as const,
  replayTransferAsReserved: [
    replayTransferCommand,
    { outcome: "replayed_transferred_reserved_cancelled:1" },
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
  wrongReview: writtenPatch(wrongLoss, {
    afterU2: "none",
    afterUnitStatus: "missing",
  }),
};
/* jscpd:ignore-end */

export const stockAllocationsModel = linkTrailModel({
  factSet: "AllocFacts",
  fields,
  initialFault: { beforeBulkQty: 3 },
  moduleName: "StockAllocationsData",
  observe: observeAllocations,
  patches,
  trail,
  victims: {
    refreshLoss: changedLoss,
    releaseBeforeFailedTransfer: failedKitTransferCommand,
  },
});
