// effects: pure
import * as v from "valibot";
import { identity } from "#fp";
import type { FormParams } from "#shared/form-data.ts";
import { fieldViews } from "#shared/rest/api-body-fields.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import {
  StockLocationEventSchema,
  type StockLocationState,
  stockLocationMoveOrRefusal,
  stockLocationNode,
} from "#shared/stock/machines.ts";
import { integerAtLeast, parseSignedInt } from "#shared/validation/number.ts";

const fields = {
  event: { body: StockLocationEventSchema, fromForm: identity },
  revision: {
    body: integerAtLeast(1, "revision must be a positive whole number"),
    fromForm: parseSignedInt,
  },
};
const formFields = Object.entries(fields);

export const StockLocationTransitionSchema = v.object(
  fieldViews(fields, "body"),
);
export type StockLocationTransition = v.InferOutput<
  typeof StockLocationTransitionSchema
>;

/** The form sends text. The same schema checks the converted values. */
export const readStockLocationTransitionForm = (form: FormParams) =>
  v.safeParse(
    StockLocationTransitionSchema,
    Object.fromEntries(
      formFields.map(([key, field]) => [
        key,
        field.fromForm(form.getString(key)),
      ]),
    ),
  );

const refusals = {
  not_empty: { key: "stock.location.error.not_empty", status: 400 },
  refused: { key: "stock.location.error.refused", status: 400 },
  stale: { key: "stock.location.error.stale", status: 409 },
} as const;

/** Why a status command writes nothing. A parallel delete can remove the
 *  row first, and that failure has no message of its own. */
export type StockLocationTransitionFailure =
  | keyof typeof refusals
  | "not-found";

export const stockLocationTransitionRefusal = (
  failure: keyof typeof refusals,
) => refusals[failure];

type StoredState = StockLocationState & { readonly revision: number };
type TransitionPlan = {
  readonly blockedByChildren: "not_empty" | null;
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
    blockedByChildren: stockLocationNode(status).requiresEmpty
      ? "not_empty"
      : null,
    changes: { revision: stored.revision + 1, status },
  });
};
