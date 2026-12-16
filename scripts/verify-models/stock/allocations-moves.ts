/** Keyed scanner-move commands and receipt projection for `StockAllocations`. */

import * as v from "valibot";
import { moveStockItem } from "#db/stock/scanner-ops.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { parseStoredMoveReceipt } from "#shared/stock/move-receipt.ts";

export const MOVE_KEY = "tla-unit-move-b2";

export type MoveAction =
  | "moveKey"
  | "moveLater"
  | "replayMove"
  | "replayMoveConflict";

export type MoveFixture = {
  readonly binB2Id: number;
  readonly binB3Id: number;
  readonly locTag: (id: number) => string;
  readonly unitId: number;
};

const MoveFailureErrorSchema = v.object({
  failure: v.string(),
  kind: v.literal("failure"),
});

const RecordedOutcomeReceiptSchema = v.object({
  destinationId: v.number(),
  kind: v.literal("recorded"),
  movedAccessories: v.array(v.unknown()),
  partialMoves: v.array(v.unknown()),
  skippedAccessories: v.array(v.object({ reason: v.string() })),
});

type ReceiptSummaryInput = {
  readonly destinationId: number;
  readonly movedAccessories: readonly unknown[];
  readonly partialMoves: readonly unknown[];
  readonly skippedAccessories: readonly { readonly reason: string }[];
};

const receiptTag = (
  receipt: ReceiptSummaryInput,
  locTag: (id: number) => string,
): string => {
  const skipReasons = receipt.skippedAccessories
    .map((entry) => entry.reason)
    .join(",");
  return `${locTag(receipt.destinationId)}_m${receipt.movedAccessories.length}_p${receipt.partialMoves.length}_s${skipReasons}`;
};

/** Summarize the stored `receipt_json` on `MOVE_KEY` (or `"none"`). */
export const storedMoveReceiptTag = (
  rawReceipt: string | null | undefined,
  locTag: (id: number) => string,
): string =>
  typeof rawReceipt !== "string"
    ? "none"
    : receiptTag(parseStoredMoveReceipt(rawReceipt), locTag);

const moveCommand = (
  locationId: number,
  includeAccessories: boolean,
  revision: number,
  idempotencyKey?: string,
): Parameters<typeof moveStockItem>[1] => ({
  allowOverload: false,
  idempotencyKey,
  includeAccessories,
  locationId,
  revision,
});

const MOVE_COMMANDS: Readonly<
  Record<
    MoveAction,
    (
      fixture: MoveFixture,
      revision: number,
    ) => Parameters<typeof moveStockItem>[1]
  >
> = {
  moveKey: (fixture, revision) =>
    moveCommand(fixture.binB2Id, true, revision, MOVE_KEY),
  moveLater: (fixture, revision) =>
    moveCommand(fixture.binB3Id, false, revision),
  replayMove: (fixture) => moveCommand(fixture.binB2Id, true, 1, MOVE_KEY),
  replayMoveConflict: (fixture) =>
    moveCommand(fixture.binB2Id, false, 1, MOVE_KEY),
};

/** Run one keyed or unkeyed unit move and project its receipt into a verdict. */
export const sendObservedMove = async (
  fixture: MoveFixture,
  action: MoveAction,
  revision: number,
): Promise<Result<unknown, string>> => {
  const res = await moveStockItem(
    fixture.unitId,
    MOVE_COMMANDS[action](fixture, revision),
  );
  if (!res.ok) {
    return errorResult(v.parse(MoveFailureErrorSchema, res.error).failure);
  }
  if (!res.value.replayed) return okResult(res.value);
  const receipt = v.parse(RecordedOutcomeReceiptSchema, res.value.receipt);
  return errorResult(`replayed_${receiptTag(receipt, fixture.locTag)}`);
};

export const isMoveAction = (action: string): action is MoveAction =>
  action in MOVE_COMMANDS;
