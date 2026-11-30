/**
 * The one value rule of each field kind. The JSON API check, the API body
 * views, and the catalogue transfer schema all derive from this table. So the
 * API, the form, and the import cannot accept different values for one field.
 */

import * as v from "valibot";
import {
  QUESTION_DISPLAY_TYPES,
  QuestionDisplayTypeSchema,
  questionDisplayTypeError,
} from "#db/question-types.ts";
import { columnName } from "#shared/column-names.ts";
import { VALID_DAY_NAMES } from "#shared/day-names.ts";
import { bindFirst, flagOfKind } from "#shared/fp-bind.ts";
import { markdownSource } from "#shared/markdown-source.ts";
import {
  dateField,
  optionalTextField,
  picklistField,
  switchField,
  textField,
  trimText,
} from "#shared/rest/api-body-fields.ts";
import type {
  ByColumn,
  ByInputKey,
  FieldKind,
  FieldSpec,
  FieldSpecs,
  StoredValue,
} from "#shared/rest/field-specs.ts";
import { commaParts } from "#shared/split.ts";
import { RecurringIntervalChoiceSchema } from "#shared/subscriptions/plan.ts";
import {
  IsoDateSchema,
  isUtcInstantOfRealDay,
} from "#shared/validation/date-string.ts";
import { integerAtLeast } from "#shared/validation/number.ts";
import { isRating } from "#shared/validation/rating.ts";
import { isWebAddress } from "#shared/validation/web-address.ts";
import { isContactField, ListingTypeSchema, MAX_DURATION_DAYS } from "#types";

/** The `fields` column: a comma-separated list of valid contact-field names,
 * so a typo ("fax") is a field error rather than a silently-dropped entry.
 * The parse matches the booking form's own read of the same string. */
const contactFieldsSchema = (message?: string) =>
  v.pipe(
    v.string(),
    v.transform(commaParts),
    v.array(
      v.custom<string>(
        (value) => typeof value === "string" && isContactField(value),
        message ?? "must be a known contact field",
      ),
    ),
    v.transform((parts) => parts.join(",")),
  );

export const fieldsSchema = contactFieldsSchema();

/** The same rule for an update, where the caller can leave the column alone. */
export const optionalFieldsSchema = v.optional(fieldsSchema);

const UTC_INSTANT_MESSAGE = "must be a UTC instant of a real calendar day";

/** No value, or a value of the base rule that passes the check. */
const noneOr = <Value>(
  base: v.GenericSchema<Value>,
  check: (value: Value) => boolean,
  message: string | undefined,
) => v.nullable(v.pipe(base, v.check(check, message)));

/** A day-count JSON key: a positive whole number within the bookable range. A
 *  typo key ("weekday") or an out-of-range count is then a field error rather
 *  than a silently-dropped override. */
const dayCountKeySchema = (message?: string) => {
  const text = v.string();
  return v.pipe(
    text,
    v.regex(
      /^[1-9]\d*$/,
      message ?? "day count must be a positive whole number",
    ),
    v.check(
      (key) => Number(key) <= MAX_DURATION_DAYS,
      message ?? `day count must be between 1 and ${MAX_DURATION_DAYS}`,
    ),
  );
};

/** The per-day-price map, with the field's own refusal message when the API
 *  body view asks for one. */
const jsonDayPricesSchema = (message?: string) =>
  v.record(dayCountKeySchema(message), integerAtLeast(0, message), message);

/** Per-day-count prices in minor units, as they appear in JSON. */
export const JsonDayPricesSchema = jsonDayPricesSchema();

/** A text that holds more than white space, trimmed. */
export const RequiredTextSchema = v.pipe(v.string(), v.trim(), v.nonEmpty());

const requiredText = () => RequiredTextSchema;

/** The value rule of each kind. A count reads its smallest value from the
 *  field. `message` is the API body's field-named refusal. Without it each
 *  rule answers valibot's own message. */
const KIND_VALUES: {
  [Kind in FieldKind]: (field: FieldSpec, message?: string) => v.GenericSchema;
} = {
  contactFields: (_field, message) => contactFieldsSchema(message),
  count: (field, message) => integerAtLeast(field.min ?? 0, message),
  date: () => IsoDateSchema,
  // An undated listing stores "".
  datetime: (_field, message) =>
    v.pipe(
      v.string(),
      v.check(
        (value) => value === "" || isUtcInstantOfRealDay(value),
        message ?? UTC_INSTANT_MESSAGE,
      ),
    ),
  dayPrices: (_field, message) => jsonDayPricesSchema(message),
  durationDays: (_field, message) =>
    v.pipe(
      integerAtLeast(1, message),
      v.maxValue(
        MAX_DURATION_DAYS,
        message ?? `must be at most ${MAX_DURATION_DAYS} days`,
      ),
    ),
  listingType: (_field, message) =>
    v.picklist(ListingTypeSchema.options, message),
  name: requiredText,
  optionalDatetime: (_field, message) =>
    noneOr(v.string(), isUtcInstantOfRealDay, message ?? UTC_INSTANT_MESSAGE),
  optionalUrl: (_field, message) =>
    noneOr(v.string(message), isWebAddress, message),
  price: (_field, message) => integerAtLeast(0, message),
  privateText: (_field, message) => v.string(message),
  questionDisplayType: () => QuestionDisplayTypeSchema,
  rating: (_field, message) => noneOr(v.number(message), isRating, message),
  recurringInterval: () => RecurringIntervalChoiceSchema,
  sealedText: requiredText,
  switch: (_field, message) => v.boolean(message),
  text: (_field, message) => v.string(message),
  weekdays: (_field, message) =>
    v.array(v.picklist(VALID_DAY_NAMES, message), message),
};

/** The value rule of one field. */
export const fieldValueSchema = (
  field: FieldSpec,
  message?: string,
): v.GenericSchema => KIND_VALUES[field.kind](field, message);

/** The kinds whose form box refuses a fraction with the whole-number rule. A
 *  price box reads a decimal amount, and the duration box has its own rule. */
/* jscpd:ignore-start -- static data, not code */
const WHOLE_NUMBER_KINDS: Record<FieldKind, boolean> = {
  contactFields: false,
  count: true,
  date: false,
  datetime: false,
  dayPrices: false,
  durationDays: false,
  listingType: false,
  name: false,
  optionalDatetime: false,
  optionalUrl: false,
  price: false,
  privateText: false,
  questionDisplayType: false,
  rating: false,
  recurringInterval: false,
  sealedText: false,
  switch: false,
  text: false,
  weekdays: false,
};
/* jscpd:ignore-end */

/** True when the field's form box takes the whole-number rule, the same
 *  rule the API check applies to the body value. */
export const isWholeNumberField = flagOfKind(WHOLE_NUMBER_KINDS);

/** The API refusals that say more than "has an invalid value". */
const API_REFUSALS: Partial<Record<FieldKind, (key: string) => string>> = {
  datetime: (key) => `${key} ${UTC_INSTANT_MESSAGE}`,
  durationDays: (key) =>
    `${key} must be a whole number from 1 to ${MAX_DURATION_DAYS}`,
  optionalDatetime: (key) => `${key} ${UTC_INSTANT_MESSAGE}`,
};

/** The message the JSON API answers when a field refuses its value. */
export const apiRefusal = (field: FieldSpec): string =>
  API_REFUSALS[field.kind]?.(columnName(field.key)) ??
  `${columnName(field.key)} has an invalid value`;

/** Both views of a field that the API reads as an optional value. The field's
 *  own refusal names it, so a bad value answers the same message the server's
 *  field read answers. */
const optionalViews = (field: FieldSpec) => {
  const view = v.optional(fieldValueSchema(field, apiRefusal(field)));
  return { create: view, update: view };
};

/** The views that `build` gives for the API key of the field. */
const viewsAtApiKey = <View>(
  build: (key: string) => View,
  field: FieldSpec,
): View => build(columnName(field.key));
const atApiKey = bindFirst(viewsAtApiKey);

/** The clean one text field takes. Markdown keeps the indentation of its
 *  first line, because four spaces start a code block. */
export const textClean = (field: FieldSpec): ((text: string) => string) =>
  field.markdown === true ? markdownSource : trimText;

/** The views of one required text, cleaned the way its field reads. */
const requiredTextViews = (field: FieldSpec) =>
  textField(columnName(field.key), undefined, textClean(field));

/** The views of a question's display type, with the question form's refusal. */
const questionDisplayTypeViews = (key: string) =>
  picklistField(key, QUESTION_DISPLAY_TYPES, questionDisplayTypeError);

/** The create and update wire views of each kind. A name and a sealed text
 *  are required text. A date is a calendar date text. A question display type
 *  is a required choice. Every other kind is optional. */
const API_FIELDS = {
  contactFields: optionalViews,
  count: optionalViews,
  date: atApiKey(dateField),
  datetime: optionalViews,
  dayPrices: optionalViews,
  durationDays: optionalViews,
  listingType: optionalViews,
  name: requiredTextViews,
  optionalDatetime: optionalViews,
  optionalUrl: optionalViews,
  price: optionalViews,
  privateText: optionalViews,
  questionDisplayType: atApiKey(questionDisplayTypeViews),
  rating: optionalViews,
  recurringInterval: optionalViews,
  sealedText: requiredTextViews,
  switch: atApiKey(switchField),
  text: atApiKey(optionalTextField),
  weekdays: optionalViews,
} as const satisfies Record<FieldKind, unknown>;

/** The create and update wire views each kind gives. */
type ApiViews = {
  [Kind in FieldKind]: ReturnType<(typeof API_FIELDS)[Kind]>;
};

/** The wire views of every field, keyed by API key. */
type ApiFieldViews<Fields extends FieldSpecs> = ByColumn<Fields, ApiViews>;

/** The wire views of every field, ready for `apiBodyPair` and `idRow`. */
export const apiFieldsOf = <const Fields extends FieldSpecs>(
  fields: Fields,
): ApiFieldViews<Fields> =>
  // Each API key holds the views of its own field kind.
  Object.fromEntries(
    fields.map((field) => [
      columnName(field.key),
      API_FIELDS[field.kind](field),
    ]),
  ) as ApiFieldViews<Fields>;

/** The value each kind carries in a catalogue transfer. JSON keys are text. */
type TransferValue = Omit<StoredValue, "dayPrices"> & {
  dayPrices: Record<string, number>;
};

/** One transfer of the fields: a required field is always present. */
export type TransferData<Fields extends FieldSpecs> = ByInputKey<
  Extract<Fields[number], { required: true }>,
  TransferValue
> &
  Partial<
    ByInputKey<Exclude<Fields[number], { required: true }>, TransferValue>
  >;

/** The exact transfer object of the fields, keyed by input name. An optional
 *  field is left out rather than given a default, so the importing table
 *  applies its own column default. */
export const transferSchema = <const Fields extends FieldSpecs>(
  fields: Fields,
) =>
  v.pipe(
    v.strictObject(
      Object.fromEntries(
        fields.map((field) => [
          field.key,
          field.required
            ? fieldValueSchema(field)
            : v.optional(fieldValueSchema(field)),
        ]),
      ),
    ),
    // The strict object checked each key against its own field's rule.
    v.transform((value) => value as TransferData<Fields>),
  );
