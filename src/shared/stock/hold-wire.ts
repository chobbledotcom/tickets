// effects: pure
import * as v from "valibot";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { textField } from "#shared/rest/api-body-fields.ts";
import { StockHoldOutcomeSchema } from "#shared/stock/holds.ts";
import {
  IdempotencyKeySchema,
  MAX_STOCK_QUANTITY,
  PositiveWholeNumber,
} from "#shared/stock/primitives.ts";
import { RevisionSchema } from "#shared/stock/revision.ts";
import { IsoDateSchema, isIsoDate } from "#shared/validation/date-string.ts";
import { positiveIntegerSchema } from "#shared/validation/number.ts";

/** The first free day must still fit in YYYY-MM-DD. */
export const LAST_HOLD_DAY = "9999-12-30";

export const ReleaseStockHoldBodySchema = v.strictObject({
  revision: RevisionSchema,
  stock_item_id: positiveIntegerSchema(
    "stock_item_id must be a positive whole number",
  ),
});

const details = {
  ...ReleaseStockHoldBodySchema.entries,
  held_for: v.pipe(
    textField("held_for").create,
    v.maxLength(
      MAX_INPUT_LENGTH,
      `held_for must be ${MAX_INPUT_LENGTH} characters or fewer`,
    ),
  ),
  last_day: v.pipe(
    v.string("last_day is required"),
    v.check(isIsoDate, "last_day has an invalid value"),
    v.maxValue(LAST_HOLD_DAY, `last_day must be ${LAST_HOLD_DAY} or earlier`),
  ),
};

export const CreateStockHoldBodySchema = v.strictObject({
  ...details,
  idempotency_key: IdempotencyKeySchema,
  quantity: v.pipe(
    positiveIntegerSchema("quantity must be a positive whole number"),
    v.maxValue(
      MAX_STOCK_QUANTITY,
      `quantity must be ${MAX_STOCK_QUANTITY} or less`,
    ),
  ),
});

export const StockHoldRowSchema = v.object({
  ...details,
  allocation_id: v.nullable(PositiveWholeNumber),
  first_day: IsoDateSchema,
  id: PositiveWholeNumber,
  outcome: StockHoldOutcomeSchema,
  quantity: PositiveWholeNumber,
});
