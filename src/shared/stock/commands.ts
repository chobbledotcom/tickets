// effects: pure
/** The commands of a stock location. The module holds the revision that
 *  each command carries and the status command. It also holds the one table
 *  of the reasons that a command writes nothing. */

import * as v from "valibot";
import type { FormParams } from "#shared/form-data.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { PlacementError } from "#shared/stock/hierarchy.ts";
import {
  STOCK_LOCATION_EMPTY_STATUSES,
  StockLocationEventSchema,
  type StockLocationState,
  stockLocationMoveOrRefusal,
} from "#shared/stock/machines.ts";
import {
  formRevisionOrNull,
  REVISION_FIELD,
  RevisionSchema,
  revisionIsStale,
} from "#shared/stock/revision.ts";

export const StockLocationTransitionSchema = v.object({
  event: StockLocationEventSchema,
  [REVISION_FIELD]: RevisionSchema,
});
export type StockLocationTransition = v.InferOutput<
  typeof StockLocationTransitionSchema
>;

/** The form sends text. The schema of the body checks the read values. */
export const readStockLocationTransitionForm = (form: FormParams) =>
  v.safeParse(StockLocationTransitionSchema, {
    event: form.getString("event"),
    [REVISION_FIELD]: formRevisionOrNull(form),
  });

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

type StoredState = StockLocationState & { readonly revision: number };
type TransitionPlan = {
  readonly blockedByContents: "not_empty" | null;
  readonly changes: StoredState;
};

/** Plan the write against the live revision. Only some moves need a contents read. */
export const planStockLocationTransition = (
  stored: StoredState,
  command: StockLocationTransition,
): Result<TransitionPlan, "refused" | "stale"> => {
  if (revisionIsStale(stored, command.revision)) return errorResult("stale");
  const status = stockLocationMoveOrRefusal(stored.status, command.event);
  if (status === "refused") return errorResult(status);
  return okResult({
    blockedByContents: STOCK_LOCATION_EMPTY_STATUSES.includes(status)
      ? "not_empty"
      : null,
    changes: { revision: stored.revision + 1, status },
  });
};
