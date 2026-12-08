// effects: pure
/** The commands of a stock location. The module holds the revision that
 *  each command carries and the status command. It also holds the one table
 *  of the reasons that a command writes nothing. */

import type * as v from "valibot";
import { okResult, type Result } from "#shared/result.ts";
import type { PlacementError } from "#shared/stock/hierarchy.ts";
import {
  STOCK_LOCATION_EMPTY_STATUSES,
  STOCK_LOCATION_MACHINE,
  type StockLocationStatus,
} from "#shared/stock/machines.ts";
import type { StoredStatus } from "#shared/stock/status-machine.ts";

export type StockLocationTransition = v.InferOutput<
  typeof STOCK_LOCATION_MACHINE.TransitionSchema
>;

/** Why a save writes nothing. */
export type StockLocationSaveFailure =
  | PlacementError
  | "notFound"
  | "path_taken"
  | "stale";

/** Why a status command writes nothing. */
export type StockLocationTransitionFailure =
  | "notFound"
  | "not_empty"
  | "refused"
  | "stale";

/** Why a delete writes nothing. */
export type StockLocationDeleteFailure = "notFound" | "not_retired";

export type StockLocationFailure =
  | StockLocationSaveFailure
  | StockLocationTransitionFailure
  | StockLocationDeleteFailure;

/* jscpd:ignore-start -- static data, not code */
/** The HTTP status of each reason that a command writes nothing. A wrong
 *  input is 400. A location in a state that refuses the command is 409. A
 *  new reason is a type error until it has a status here. */
export const STOCK_LOCATION_FAILURE_STATUS = {
  child_rank: 400,
  code_invalid: 400,
  not_empty: 409,
  not_retired: 409,
  notFound: 404,
  parent_closed: 409,
  parent_inside: 400,
  parent_missing: 400,
  parent_rank: 400,
  path_taken: 400,
  refused: 409,
  stale: 409,
} as const satisfies Record<StockLocationFailure, number>;
/* jscpd:ignore-end */

type StoredState = StoredStatus<StockLocationStatus>;
type TransitionPlan = {
  readonly blockedByContents: "not_empty" | null;
  readonly changes: StoredState;
};

/** Plan the write against the live revision. Only some moves need a contents read. */
export const planStockLocationTransition = (
  stored: StoredState,
  command: StockLocationTransition,
): Result<TransitionPlan, "refused" | "stale"> => {
  const planned = STOCK_LOCATION_MACHINE.plan(stored, command);
  if (!planned.ok) return planned;
  return okResult({
    blockedByContents: STOCK_LOCATION_EMPTY_STATUSES.includes(
      planned.value.status,
    )
      ? "not_empty"
      : null,
    changes: planned.value,
  });
};
