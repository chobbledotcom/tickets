// effects: pure
/** The commands of a stock location. The module holds the status command
 *  type and the one table of the reasons that a command writes nothing. */

import type * as v from "valibot";
import type { PlacementError } from "#shared/stock/hierarchy.ts";
import type { STOCK_LOCATION_MACHINE } from "#shared/stock/machines.ts";
import {
  SHARED_STOCK_FAILURE_STATUS,
  type StatusDeleteFailure,
  type StatusTransitionFailure,
} from "#shared/stock/status-machine.ts";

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
  | StatusTransitionFailure
  | "not_empty";

export type StockLocationFailure =
  | StockLocationSaveFailure
  | StockLocationTransitionFailure
  | StatusDeleteFailure;

/* jscpd:ignore-start -- static data, not code */
/** The HTTP status of each reason that a command writes nothing. A wrong
 *  input is 400. A location in a state that refuses the command is 409. A
 *  new reason is a type error until it has a status here. */
export const STOCK_LOCATION_FAILURE_STATUS = {
  ...SHARED_STOCK_FAILURE_STATUS,
  child_rank: 400,
  code_invalid: 400,
  not_empty: 409,
  parent_closed: 409,
  parent_inside: 400,
  parent_missing: 400,
  parent_rank: 400,
  path_taken: 400,
} as const satisfies Record<StockLocationFailure, number>;
/* jscpd:ignore-end */
