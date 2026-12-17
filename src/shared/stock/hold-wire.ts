// effects: pure
/** A hold includes its last day. The next day must still fit in YYYY-MM-DD. */
import * as v from "valibot";
import { camelCaseKeys } from "#shared/column-names.ts";
import type { FormParams } from "#shared/form-data.ts";
import { StockHoldOutcomeSchema } from "#shared/stock/holds.ts";
import {
  IdempotencyKeySchema,
  NonNegativeWholeNumber,
  PositiveWholeNumber,
  StockQuantitySchema,
} from "#shared/stock/primitives.ts";
import { RevisionSchema } from "#shared/stock/revision.ts";
import {
  IsoDateSchema,
  parseDateStringOrThrow,
} from "#shared/validation/date-string.ts";
import { PositiveIntSchema } from "#shared/validation/number.ts";
import {
  NonEmptyTextSchema,
  RequiredTextSchema,
} from "#shared/validation/string.ts";

export const LAST_HOLD_DAY = "9999-12-30";

const holdDetails = {
  held_for: RequiredTextSchema,
  last_day: v.pipe(IsoDateSchema, v.maxValue(LAST_HOLD_DAY)),
  quantity: StockQuantitySchema,
};

const commandDay = v.pipe(
  holdDetails.last_day,
  v.transform((day) => parseDateStringOrThrow(day, "last_day")),
);

export const ReleaseStockHoldBodySchema = v.strictObject({
  revision: RevisionSchema,
  stock_item_id: PositiveWholeNumber,
});

export const CreateStockHoldBodySchema = v.strictObject({
  ...ReleaseStockHoldBodySchema.entries,
  ...holdDetails,
  idempotency_key: IdempotencyKeySchema,
});

export const StockHoldRowSchema = v.object({
  ...ReleaseStockHoldBodySchema.entries,
  ...holdDetails,
  allocation_id: v.nullable(PositiveWholeNumber),
  first_day: IsoDateSchema,
  id: PositiveWholeNumber,
  outcome: StockHoldOutcomeSchema,
});

export const StockHoldConflictSchema = v.variant("code", [
  v.object({
    available: NonNegativeWholeNumber,
    code: v.literal("hold_unavailable"),
    conflict_day: IsoDateSchema,
    error: NonEmptyTextSchema,
  }),
  v.object({
    code: v.picklist([
      "hold_invalid",
      "idempotency_conflict",
      "item_missing",
      "stale",
      "warehouse_disabled",
    ]),
    error: NonEmptyTextSchema,
  }),
]);

const holdForm = {
  csrfToken: v.optional(v.string()),
  revision: PositiveIntSchema,
};

const reviewFields = {
  ...holdForm,
  ...camelCaseKeys(holdDetails),
  lastDay: commandDay,
  quantity: v.pipe(PositiveIntSchema, StockQuantitySchema),
};

const createForm = v.variant("intent", [
  v.strictObject({ ...reviewFields, intent: v.literal("review") }),
  v.strictObject({
    ...reviewFields,
    idempotencyKey: IdempotencyKeySchema,
    intent: v.literal("create"),
  }),
]);

const releaseForm = v.strictObject({
  ...holdForm,
  holdId: PositiveIntSchema,
  returnTo: v.optional(v.string()),
});

const singleFields = (form: FormParams) => {
  const fields = Object.fromEntries(form);
  return form.size === Object.keys(fields).length ? fields : null;
};

export const CreateHoldCommandSchema = v.pipe(
  v.strictObject({
    ...CreateStockHoldBodySchema.entries,
    last_day: commandDay,
  }),
  v.transform(camelCaseKeys),
);

const holdForms = { create: createForm, release: releaseForm };

export const readHoldForm = <Kind extends keyof typeof holdForms>(
  kind: Kind,
  form: FormParams,
) => v.safeParse(holdForms[kind], singleFields(form));
