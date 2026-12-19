/** Keyed scanner-move commands for `StockAllocations`. */

import * as v from "valibot";
import { stockLocationWrites } from "#db/stock/locations.ts";
import { moveStockItem } from "#db/stock/scanner-ops.ts";
import { requiredMapValue } from "#fp";
import {
  addLocation,
  locationForm,
} from "#scripts/verify-models/stock/fixtures.ts";
import {
  errorResult,
  okResult,
  type Result,
  requireSuccess,
} from "#shared/result.ts";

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

export const prepareBins = async (homeId: number) => {
  await addLocation("DEPOT", "");
  const shelf = await addLocation("SHELF", "SITE");
  const binB2 = requireSuccess(
    await stockLocationWrites.create({
      ...locationForm("B2", shelf.path, null),
      kind: "bin",
    }),
  );
  const binB3 = await addLocation("B3", "SITE");
  const locTags = new Map<number, string>([
    [homeId, "home"],
    [binB2.id, "b2"],
    [binB3.id, "b3"],
  ]);
  return {
    binB2Id: binB2.id,
    binB3Id: binB3.id,
    locTag: (id: number) => requiredMapValue(locTags, id),
    moveShelf: async () =>
      okResult(
        requireSuccess(
          await stockLocationWrites.update(
            shelf.id,
            locationForm(shelf.code, "DEPOT", shelf.revision),
          ),
        ),
      ),
  };
};

const MoveFailureErrorSchema = v.object({
  failure: v.string(),
  kind: v.literal("failure"),
});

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
    moveCommand(fixture.binB3Id, false, 1, MOVE_KEY),
};

/** Run one keyed or unkeyed unit move and return its verdict. */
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
  return res.value.replayed ? errorResult("replayed") : okResult(res.value);
};

export const isMoveAction = (action: string): action is MoveAction =>
  action in MOVE_COMMANDS;
