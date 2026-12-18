/**
 * Command execution observer for `verification/StockAllocations.tla`.
 * Runs real allocation, manual-hold transfer, plan approval, replay,
 * scanner move, and item status commands against the fixture database.
 */

import { FakeTime } from "@std/testing/time";
import { transitionStockAllocations } from "#db/stock/allocations/transitions.ts";
import { allocateStockToBooking } from "#db/stock/allocations/writes.ts";
import { approveStockPlan } from "#db/stock/forecast/plan-approve.ts";
import { transitionStockItem } from "#db/stock/items.ts";
import {
  commandResult,
  placeHold,
  releaseHold,
} from "#scripts/verify-models/stock/allocations-claims.ts";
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
  buildPlanCommand,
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

export type { AllocCommand };

const ALLOCATION_EVENTS: Readonly<
  Partial<
    Record<AllocCommand[0], "cancel" | "check_out" | "return" | "preview">
  >
> = {
  cancelAlloc: "cancel",
  checkOut: "check_out",
  previewLoss: "preview",
  returnAlloc: "return",
  returnReviewed: "return",
};

const ITEM_EVENTS: Readonly<Partial<Record<AllocCommand[0], StockItemEvent>>> =
  {
    finishMaint: "finish_maintenance",
    manualCheckIn: "check_in",
    manualCheckout: "check_out",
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
  replayTransfer: { includeKit: true, keyed: true },
  transferExpired: { includeKit: false, keyed: false },
  transferHold: { includeKit: false, keyed: false },
  transferHoldFailKit: { includeKit: true, keyed: false },
  transferHoldKey: { includeKit: true, keyed: true },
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
  readonly event: "cancel" | "check_out" | "preview" | "return";
  readonly expectedPath: string | undefined;
  readonly fixture: AllocationsFixture;
  readonly itemId: number;
  readonly listingAttendeeId: number;
  readonly pegAllocation: StoredAllocationsSnapshot["pegAllocation"];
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
      event === "return" || event === "preview" ? "checked_out" : "reserved";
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
  if (target.event === "preview") return target.fixture.loss.preview(active.id);
  const pin = { id: active.id, revision: active.revision };
  const peg = target.pegAllocation;
  const returnTarget =
    target.expectedPath === undefined
      ? pin
      : {
          ...pin,
          expectedLocationId: target.fixture.binB2Id,
          expectedLocationPath: target.expectedPath,
        };
  const res = await transitionStockAllocations({
    event: target.event,
    targets:
      target.event === "cancel" && peg?.status === "reserved"
        ? [pin, { id: peg.id, revision: peg.revision }]
        : [returnTarget],
  });
  return commandResult(res);
};

const recordBulkSlot1Id = (
  fixture: AllocationsFixture,
  allocs: StoredAllocationsSnapshot["allocs"],
  newId: number,
): void => {
  const [b1aId, b1bId] = fixture.getB1State();
  const aLive = allocs.some((row) => row.id === b1aId);
  fixture.setB1State(aLive ? [b1aId, newId] : [newId, b1bId]);
};

const sendPlanApproval = async (
  fixture: AllocationsFixture,
  allocs: StoredAllocationsSnapshot["allocs"],
): Promise<Result<unknown, string>> => {
  const command = requireValue(
    fixture.getPlanCommand(),
    "Missing Friday review",
  );
  const result = await approveStockPlan(command);
  if (!result.ok) return errorResult(result.error.code);
  const value = result.value;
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
  return commandResult(res);
};

const transferReview = (
  fixture: AllocationsFixture,
  action: AllocCommand[0],
  item: AllocItemId,
  { hold, revision }: StoredAllocationsSnapshot,
) => {
  if (action === "replayTransfer") {
    return requireValue(fixture.getTransfer(), "Missing transfer");
  }
  const selected = hold(
    item === 1
      ? "holdUnit"
      : action === "transferExpired"
        ? "holdFriday"
        : "holdSunday",
  );
  const review = {
    holdId: selected.id,
    holdRevision: selected.revision,
    revision: revision(item),
  };
  if (action === "transferHoldKey") fixture.setTransfer(review);
  return review;
};

const sendSlotCommand = (
  fixture: AllocationsFixture,
  [action, item, slot, expectedPath]: readonly [
    AllocCommand[0],
    AllocItemId,
    AllocSlotId,
    string | undefined,
  ],
  snapshot: StoredAllocationsSnapshot,
): Promise<Result<unknown, string>> => {
  const { allocs, pegAllocation } = snapshot;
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
      ...transferReview(fixture, action, item, snapshot),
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
      pegAllocation,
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

type AllocationFault = "refreshLoss" | "releaseBeforeFailedTransfer";

const send = async (
  fixture: AllocationsFixture,
  command: AllocCommand,
  snapshot: StoredAllocationsSnapshot,
  fault?: AllocationFault,
): Promise<Result<unknown, string>> => {
  const [action, item, slot, expectedPath] = command;
  switch (action) {
    case "saturday":
    case "sunday":
      fixture.advanceDay();
      return okResult(undefined);
    case "restorePeg":
      return transitionStockItem(fixture.pegId, {
        event: "check_in",
        revision: snapshot.pegRevision,
      });
    case "holdWeekend":
      fixture.setPlanCommand(await buildPlanCommand(fixture, PLAN_KEY));
      return placeHold(action, fixture.bulkId, snapshot.revision(2));
    case "holdUnit":
    case "holdFriday":
    case "holdSunday":
      return placeHold(
        action,
        itemIdFor(fixture, item),
        snapshot.revision(item),
      );
    case "releaseHold":
      return releaseHold(
        snapshot.hold(item === 1 ? "holdUnit" : "holdWeekend"),
      );
    case "wrongLoss":
      return fixture.loss.report("wrong");
    case "markLost":
    case "staleMarkLost":
      return fixture.loss.report(
        fault === "refreshLoss" ? "bypass" : "reviewed",
      );
    case "returnAfterLost": {
      const { id, revision } = fixture.loss.returned();
      return commandResult(
        await transitionOneAllocation(id, revision, "return"),
      );
    }
  }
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
  const result = await sendSlotCommand(
    fixture,
    [action, item, slot, expectedPath],
    snapshot,
  );
  if (fault === "releaseBeforeFailedTransfer") {
    requireSuccess(
      await releaseHold(snapshot.hold("holdUnit")),
      "Control cannot release the hold",
    );
  }
  return result;
};

const observeRaw = (clock: FakeTime) =>
  observeLinkTrail({
    fieldsOf: ([action, item, slot, expectedPath = ""]: AllocCommand) => ({
      action,
      expectedPath,
      item,
      slot,
    }),
    prepare: () => prepareAllocationsFixture(() => clock.tick(86_400_000)),
    send,
    stored: storedAllocationsSnapshot,
  });

/** Start on Friday. Advance one site day at a time. */
export const observeAllocations = async (
  commands: readonly AllocCommand[],
  fault?: AllocationFault,
) => {
  using clock = new FakeTime("2026-06-12T10:00:00.000Z");
  return await observeRaw(clock)(commands, fault);
};
