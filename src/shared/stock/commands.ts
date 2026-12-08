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
import { integerAtLeast, parseSignedInt } from "#shared/validation/number.ts";

/** The name of the form box and of the body key that hold the revision. */
export const REVISION_FIELD = "revision";

/** The revision that a command read. Each write of a location adds one, so
 *  a command with an old revision is stale. Each body reads this schema. */
export const RevisionSchema = integerAtLeast(
  1,
  "revision must be a positive whole number",
);

/** The revision that a form sends. Null is a text that is no whole number.
 *  No stored revision is null, so such a form is stale. */
export const formRevisionOrNull = (form: FormParams): number | null =>
  parseSignedInt(form.getString(REVISION_FIELD));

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

/** Plan the write against the live revision. Only some moves need a child read. */
export const planStockLocationTransition = (
  stored: StoredState,
  command: StockLocationTransition,
): Result<TransitionPlan, "refused" | "stale"> => {
  if (stored.revision !== command.revision) return errorResult("stale");
  const status = stockLocationMoveOrRefusal(stored.status, command.event);
  if (status === "refused") return errorResult(status);
  return okResult({
    blockedByContents: STOCK_LOCATION_EMPTY_STATUSES.includes(status)
      ? "not_empty"
      : null,
    changes: { revision: stored.revision + 1, status },
  });
};

/** Why an update cannot start from the row that its page read, or null. A
 *  parallel delete can remove the row after the route loads it. */
export const unreadRowOrNull = (
  stored: { readonly revision: number } | undefined,
  expectedRevision: number | null,
): "notFound" | "stale" | null => {
  if (stored === undefined) return "notFound";
  return stored.revision === expectedRevision ? null : "stale";
};
