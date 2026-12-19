// effects: pure
/** A hold includes its last day. The next day must still fit in YYYY-MM-DD. */
import * as v from "valibot";
import { camelCaseKeys } from "#shared/column-names.ts";
import type { FormParams } from "#shared/form-data.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { textField } from "#shared/rest/api-body-fields.ts";
import { StockHoldOutcomeSchema } from "#shared/stock/holds.ts";
import {
  IdempotencyKeySchema,
  MAX_STOCK_QUANTITY,
  NonNegativeWholeNumber,
  PositiveWholeNumber,
} from "#shared/stock/primitives.ts";
import { RevisionSchema } from "#shared/stock/revision.ts";
import {
  IsoDateSchema,
  isIsoDate,
  parseDateStringOrThrow,
} from "#shared/validation/date-string.ts";
import {
  PositiveIntSchema,
  positiveIntegerSchema,
} from "#shared/validation/number.ts";
import {
  NonEmptyTextSchema,
  RequiredTextSchema,
} from "#shared/validation/string.ts";

/** The first free day must still fit in YYYY-MM-DD. */
export const LAST_HOLD_DAY = "9999-12-30";

export const ReleaseStockHoldBodySchema = v.strictObject({
  revision: RevisionSchema,
  stock_item_id: positiveIntegerSchema(
    "stock_item_id must be a positive whole number",
  ),
});

const holdDetails = {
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
  quantity: v.pipe(
    positiveIntegerSchema("quantity must be a positive whole number"),
    v.maxValue(
      MAX_STOCK_QUANTITY,
      `quantity must be ${MAX_STOCK_QUANTITY} or less`,
    ),
  ),
};

const details = {
  ...ReleaseStockHoldBodySchema.entries,
  ...holdDetails,
};

export const CreateStockHoldBodySchema = v.strictObject({
  ...details,
  idempotency_key: IdempotencyKeySchema,
});

export const StockHoldRowSchema = v.object({
  ...details,
  allocation_id: v.nullable(PositiveWholeNumber),
  first_day: IsoDateSchema,
  id: PositiveWholeNumber,
  outcome: StockHoldOutcomeSchema,
  quantity: PositiveWholeNumber,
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
      "hold_missing",
      "idempotency_conflict",
      "item_missing",
      "stale",
      "warehouse_disabled",
    ]),
    error: NonEmptyTextSchema,
  }),
]);

const commandDay = v.pipe(
  holdDetails.last_day,
  v.transform((day) => parseDateStringOrThrow(day, "last_day")),
);

const holdForm = {
  csrfToken: v.optional(v.string()),
  revision: PositiveIntSchema,
};

const formQuantity = v.pipe(PositiveIntSchema, holdDetails.quantity);

const reviewFields = {
  ...holdForm,
  ...camelCaseKeys({
    held_for: RequiredTextSchema,
    last_day: holdDetails.last_day,
    quantity: formQuantity,
  }),
  lastDay: commandDay,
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
