// effects: pure
import * as v from "valibot";
import { StockHoldOutcomeSchema } from "#shared/stock/holds.ts";
import {
  IdempotencyKeySchema,
  PositiveWholeNumber,
} from "#shared/stock/primitives.ts";
import { RevisionSchema } from "#shared/stock/revision.ts";
import { IsoDateSchema } from "#shared/validation/date-string.ts";
import { RequiredTextSchema } from "#shared/validation/string.ts";

/** The first free day must still fit in YYYY-MM-DD. */
export const LAST_HOLD_DAY = "9999-12-30";

export const ReleaseStockHoldBodySchema = v.strictObject({
  revision: RevisionSchema,
  stock_item_id: PositiveWholeNumber,
});

const details = {
  ...ReleaseStockHoldBodySchema.entries,
  held_for: RequiredTextSchema,
  last_day: v.pipe(IsoDateSchema, v.maxValue(LAST_HOLD_DAY)),
};

export const CreateStockHoldBodySchema = v.strictObject({
  ...details,
  idempotency_key: IdempotencyKeySchema,
});

export const StockHoldRowSchema = v.object({
  ...details,
  first_day: IsoDateSchema,
  id: PositiveWholeNumber,
  outcome: StockHoldOutcomeSchema,
  quantity: PositiveWholeNumber,
});
