/**
 * Command execution observer for `verification/StockAllocations.tla`.
 * Runs real allocation, manual-hold transfer, plan approval, replay,
 * scanner move, and item status commands against the fixture database.
 */

import { FakeTime } from "@std/testing/time";
import { withTransaction } from "#db/client.ts";
import { transitionStockAllocations } from "#db/stock/allocations/transitions.ts";
import { allocateStockToBooking } from "#db/stock/allocations/writes.ts";
import {
  approveStockPlan,
  planApprovalInputFrom,
} from "#db/stock/forecast/plan-approve.ts";
import { readForecastSnapshotOn } from "#db/stock/forecast/reads.ts";
import { transitionStockItem } from "#db/stock/items.ts";
import {
  ALLOCATION_KEYS,
  type AllocationsFixture,
  type AllocCommand,
  type AllocItemId,
  PLAN_KEY,
  prepareAllocationsFixture,
  REPLAY_KEY,
  type StoredAllocationsSnapshot,
  storedAllocationsSnapshot,
} from "#scripts/verify-models/stock/allocations-fixture.ts";
import {
  isMoveAction,
  sendObservedMove,
} from "#scripts/verify-models/stock/allocations-moves.ts";
import {
  type AllocSlotId,
  reportedOutcome,
  sendReviewed,
} from "#scripts/verify-models/stock/allocations-review.ts";
import { transitionOneAllocation } from "#scripts/verify-models/stock/booking-setup.ts";
import { keyedWriteOutcome } from "#scripts/verify-models/stock/fixtures.ts";
import {
  findLinkPair,
  observeLinkTrail,
} from "#scripts/verify-models/stock/link-model.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  errorResult,
  okResult,
  type Result,
  requireSuccess,
} from "#shared/result.ts";
import type { StockItemEvent } from "#shared/stock/machines.ts";
import type { ApproveStockPlanCommand } from "#shared/stock/plan/result.ts";
import { buildGroupReviewFacts } from "#shared/stock/plan/review.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";

export type { AllocCommand };

const toCodeResult = <Value>(
  result: Result<Value, { readonly code: string }>,
): Result<Value, string> =>
  result.ok ? okResult(result.value) : errorResult(result.error.code);

const ALLOCATION_EVENTS: Readonly<
  Partial<
    Record<AllocCommand[0], "cancel" | "check_out" | "mark_lost" | "return">
  >
> = {
  cancelAlloc: "cancel",
  checkOut: "check_out",
  markLost: "mark_lost",
  returnAlloc: "return",
  returnReviewed: "return",
};

const ITEM_EVENTS: Readonly<Partial<Record<AllocCommand[0], StockItemEvent>>> =
  {
    finishMaint: "finish_maintenance",
    manualCheckIn: "check_in",
    manualCheckout: "check_out",
    manualRelease: "release",
    manualReserve: "reserve",
    startMaint: "start_maintenance",
  };

const KEYED_ALLOC_STATUS: Readonly<
  Partial<Record<AllocCommand[0], "checked_out" | "reserved">>
> = {
  replayCheckedOut: "checked_out",
  replayReserved: "reserved",
  reserveKey: "reserved",
};

const TRANSFER_CONFIG: Readonly<
  Partial<
    Record<
      AllocCommand[0],
      { readonly includeKit: boolean; readonly keyed: boolean }
    >
  >
> = {
  replayTransfer: { includeKit: false, keyed: true },
  transferHold: { includeKit: false, keyed: false },
  transferHoldFailKit: { includeKit: true, keyed: false },
  transferHoldKey: { includeKit: false, keyed: true },
};

const itemIdFor = (fixture: AllocationsFixture, item: AllocItemId): number =>
  item === 1 ? fixture.unitId : fixture.bulkId;

const sendKeyedAlloc = async (
  itemId: number,
  listingAttendeeId: number,
  status: "checked_out" | "reserved",
): Promise<Result<unknown, string>> =>
  keyedWriteOutcome(
    await allocateStockToBooking({
      idempotencyKey: REPLAY_KEY,
      listingAttendeeId,
      quantity: 1,
      status,
      stockItemId: itemId,
    }),
  );

type ActiveTransitionTarget = {
  readonly allocs: StoredAllocationsSnapshot["allocs"];
  readonly event: "cancel" | "check_out" | "mark_lost" | "return";
  readonly expectedPath: string | undefined;
  readonly fixture: AllocationsFixture;
  readonly itemId: number;
  readonly listingAttendeeId: number;
};

const targetActiveAllocation = ({
  allocs,
  event,
  fixture,
  itemId,
  listingAttendeeId,
}: ActiveTransitionTarget) => {
  if (itemId === fixture.bulkId && listingAttendeeId === fixture.slots[1]) {
    const [b1aId, b1bId] = fixture.getB1State();
    const rowA = allocs.find((row) => row.id === b1aId);
    const rowB = allocs.find((row) => row.id === b1bId);
    const wantStatus =
      event === "return" || event === "mark_lost" ? "checked_out" : "reserved";
    const matched =
      [rowA, rowB].find((row) => row?.status === wantStatus) ?? rowA;
    return requireValue(matched, "Missing bulk slot 1 claim");
  }
  return requireValue(
    findLinkPair(allocs, ...ALLOCATION_KEYS, itemId, listingAttendeeId),
    "Missing active allocation",
  );
};

const sendTransition = async (
  target: ActiveTransitionTarget,
): Promise<Result<unknown, string>> => {
  const active = targetActiveAllocation(target);
  const pin = { id: active.id, revision: active.revision };
  const res = await transitionStockAllocations({
    event: target.event,
    targets: [
      target.expectedPath === undefined
        ? pin
        : {
            ...pin,
            expectedLocationId: target.fixture.binB2Id,
            expectedLocationPath: target.expectedPath,
          },
    ],
  });
  if (
    res.ok &&
    target.event === "mark_lost" &&
    target.itemId === target.fixture.bulkId
  ) {
    const [b1aId, b1bId] = target.fixture.getB1State();
    target.fixture.setB1State([b1aId, b1bId, active.id, active.revision]);
  }
  return toCodeResult(res);
};

const recordBulkSlot1Id = (
  fixture: AllocationsFixture,
  allocs: StoredAllocationsSnapshot["allocs"],
  newId: number,
): void => {
  const [b1aId, b1bId, lostId, lostRev] = fixture.getB1State();
  const aLive = allocs.some((row) => row.id === b1aId);
  fixture.setB1State(
    aLive ? [b1aId, newId, lostId, lostRev] : [newId, b1bId, lostId, lostRev],
  );
};

const buildPlanCommand = async (
  fixture: AllocationsFixture,
): Promise<ApproveStockPlanCommand> => {
  const bookingIds = [
    fixture.slots[1],
    fixture.slots[2],
    fixture.slots[3],
  ] as const;
  const today = parseDateStringOrThrow("2026-06-12", "plan today");
  const snapshot = await withTransaction((tx) =>
    readForecastSnapshotOn(tx, { extraBookingIds: bookingIds, today }),
  );
  const review = buildGroupReviewFacts(planApprovalInputFrom(snapshot, today));
  const command: ApproveStockPlanCommand = {
    bookingIds,
    idempotencyKey: PLAN_KEY,
    picks: bookingIds.map((listingAttendeeId) => ({
      listingAttendeeId,
      quantity: 1,
      stockItemId: fixture.bulkId,
    })),
    review,
  };
  fixture.setPlanCommand(command);
  return command;
};

const sendPlanApproval = async (
  fixture: AllocationsFixture,
  allocs: StoredAllocationsSnapshot["allocs"],
): Promise<Result<unknown, string>> => {
  const command = fixture.getPlanCommand() ?? (await buildPlanCommand(fixture));
  const value = requireSuccess(await approveStockPlan(command));
  if (!value.replayed) {
    const slot1Row = requireValue(
      value.allocations.find(
        (row) => row.listingAttendeeId === fixture.slots[1],
      ),
      "Missing approved slot 1 allocation",
    );
    recordBulkSlot1Id(fixture, allocs, slot1Row.id);
  }
  return reportedOutcome({ kind: "approve", result: value });
};

const sendNewAllocation = async (
  fixture: AllocationsFixture,
  allocs: StoredAllocationsSnapshot["allocs"],
  item: AllocItemId,
  slot: AllocSlotId,
  action: "checkoutNow" | "reserve",
): Promise<Result<unknown, string>> => {
  const res = await allocateStockToBooking({
    listingAttendeeId: fixture.slots[slot],
    quantity: 1,
    status: action === "reserve" ? "reserved" : "checked_out",
    stockItemId: itemIdFor(fixture, item),
  });
  if (res.ok && item === 2 && slot === 1) {
    recordBulkSlot1Id(fixture, allocs, res.value.allocation.id);
  }
  return toCodeResult(res);
};

const sendSlotCommand = (
  fixture: AllocationsFixture,
  [action, item, slot, expectedPath]: readonly [
    AllocCommand[0],
    AllocItemId,
    AllocSlotId,
    string | undefined,
  ],
  { allocs, revision }: StoredAllocationsSnapshot,
): Promise<Result<unknown, string>> => {
  const itemId = itemIdFor(fixture, item);
  const listingAttendeeId = fixture.slots[slot];
  const keyedStatus = KEYED_ALLOC_STATUS[action];
  if (keyedStatus !== undefined) {
    return sendKeyedAlloc(itemId, listingAttendeeId, keyedStatus);
  }
  if (action === "reserveReviewed" || action === "replayReviewed") {
    return sendReviewed(fixture, itemId, slot, { kind: "assign" });
  }
  const transfer = TRANSFER_CONFIG[action];
  if (transfer !== undefined) {
    return sendReviewed(fixture, itemId, slot, {
      ...transfer,
      kind: "transfer_hold",
      revision: revision(item),
    });
  }
  const allocEvent = ALLOCATION_EVENTS[action];
  if (allocEvent !== undefined) {
    return sendTransition({
      allocs,
      event: allocEvent,
      expectedPath,
      fixture,
      itemId,
      listingAttendeeId,
    });
  }
  return sendNewAllocation(
    fixture,
    allocs,
    item,
    slot,
    action === "reserve" ? "reserve" : "checkoutNow",
  );
};

const send = async (
  fixture: AllocationsFixture,
  command: AllocCommand,
  snapshot: StoredAllocationsSnapshot,
): Promise<Result<unknown, string>> => {
  const [action, item, slot, expectedPath] = command;
  if (action === "moveShelf") return fixture.moveShelf();
  if (action === "approvePlan" || action === "replayPlan") {
    return sendPlanApproval(fixture, snapshot.allocs);
  }
  if (isMoveAction(action)) {
    return sendObservedMove(fixture, action, snapshot.revision(1));
  }
  if (slot === 0) {
    return transitionStockItem(itemIdFor(fixture, item), {
      event: requireValue(ITEM_EVENTS[action], `Unknown item event ${action}`),
      revision: snapshot.revision(item),
    });
  }
  if (action === "staleMarkLost" || action === "returnAfterLost") {
    const [, , lostId, lostRev] = fixture.getB1State();
    return toCodeResult(
      await transitionOneAllocation(
        lostId,
        lostRev,
        action === "staleMarkLost" ? "mark_lost" : "return",
      ),
    );
  }
  return sendSlotCommand(fixture, [action, item, slot, expectedPath], snapshot);
};

const observeRaw = observeLinkTrail({
  fieldsOf: ([action, item, slot, expectedPath = ""]: AllocCommand) => ({
    action,
    expectedPath,
    item,
    slot,
  }),
  prepare: prepareAllocationsFixture,
  send,
  stored: storedAllocationsSnapshot,
});

/** Pin site date to Friday before Saturday/Sunday slots so early handovers on
 *  Sunday are observed against Saturday reservations. */
export const observeAllocations = async (commands: readonly AllocCommand[]) => {
  using _clock = new FakeTime("2026-06-12T10:00:00.000Z");
  return await observeRaw(commands);
};
