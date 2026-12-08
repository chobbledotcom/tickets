// effects: pure
/**
 * The one record of each field kind. Each entry holds all the facts of its
 * kind that do not need crypto or the catalog. The layers that need those keep
 * their own table keyed by the kind. An entry names its body read and its form
 * read. The read layer holds one function for each name, so this table stays
 * pure.
 */

import * as v from "valibot";
import {
  QUESTION_ANSWER_LEVELS,
  QUESTION_DISPLAY_TYPES,
  type QuestionAnswerLevel,
  QuestionAnswerLevelSchema,
  type QuestionDisplayType,
  QuestionDisplayTypeSchema,
  questionDisplayTypeError,
} from "#db/question-types.ts";
import type { ValueForm } from "#shared/admin-api-example/field-docs.ts";
import { TEXT } from "#shared/admin-api-example/value-forms.ts";
import { columnName } from "#shared/column-names.ts";
import { VALID_DAY_NAMES } from "#shared/day-names.ts";
import { bindFirst, constant } from "#shared/fp-bind.ts";
import { markdownSource } from "#shared/markdown-source.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";
import {
  dateField,
  optionalTextField,
  picklistField,
  sameViews,
  switchField,
  textField,
  trimText,
} from "#shared/rest/api-body-fields.ts";
import type { FieldKind, FieldSpec } from "#shared/rest/field-specs.ts";
import { commaParts } from "#shared/split.ts";
import {
  type RecurringIntervalChoice,
  RecurringIntervalChoiceSchema,
  RecurringIntervalSchema,
} from "#shared/subscriptions/plan.ts";
import {
  IsoDateSchema,
  isUtcInstantOfRealDay,
} from "#shared/validation/date-string.ts";
import { integerAtLeast } from "#shared/validation/number.ts";
import { isRating, MAX_RATING } from "#shared/validation/rating.ts";
import { isWebAddress } from "#shared/validation/web-address.ts";
import {
  type DayPrices,
  isContactField,
  type ListingFields,
  type ListingType,
  ListingTypeSchema,
  MAX_DURATION_DAYS,
} from "#types";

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

const fieldsSchema = contactFieldsSchema();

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

/** The clean one text field takes. Markdown keeps the indentation of its
 *  first line, because four spaces start a code block. */
export const textClean = (field: FieldSpec): ((text: string) => string) =>
  field.markdown === true ? markdownSource : trimText;

/** The reads that take a value from a JSON body. */
export type BodyReadName = "checked" | "date" | "requiredText";

/** The reads that take a value from a checked form box. */
export type FormReadName =
  | "asSent"
  | "calendarDate"
  | "commaList"
  | "localTime"
  | "optionalLocalTime"
  | "orDefault"
  | "price"
  | "switch"
  | "webAddress"
  | "wholeNumber";

/** The facts of one field kind. `stored` gives only the type of the stored
 *  value. `value` is the value rule: `message` is the API body's field-named
 *  refusal, and without it each rule answers valibot's own message.
 *  `refusal` is the API refusal for the API key. `view` gives the create and
 *  update wire views. `createValue` is the value a create reads for a field
 *  it leaves out. `nullValue` is the value a JSON `null` writes, from the
 *  value the field keeps. `newRow` is the first value of a new row.
 *  `transferSkip` is true when a stored value carries nothing a transfer must
 *  keep. `wholeNumber` gives the form box the whole-number rule. `capped`
 *  gives the field the input length cap. `docs` is the value form on the
 *  docs page. */
type KindSpec = {
  readonly bodyRead: BodyReadName;
  readonly capped: boolean;
  readonly createValue: (field: FieldSpec) => unknown;
  readonly docs: (field: FieldSpec) => ValueForm;
  readonly formRead: FormReadName;
  readonly newRow: (field: FieldSpec) => unknown;
  readonly nullValue: (kept: unknown) => unknown;
  readonly refusal: (key: string) => string;
  readonly stored: unknown;
  readonly transferSkip: (value: unknown) => boolean;
  readonly value: (
    message: string | undefined,
    field: FieldSpec,
  ) => v.GenericSchema;
  readonly view: (field: FieldSpec, kind: KindSpec) => unknown;
  readonly wholeNumber: boolean;
};

/** Names the type of the value a kind stores. The value itself is unused. */
const stores = <Value>(): Value | undefined => undefined;

const noValue = constant(undefined);

/** The declared default of the field. */
const declaredDefault = (field: FieldSpec): unknown => field.default;

/** The value that the field keeps. */
const keptAsIs = (kept: unknown): unknown => kept;

/** Both views of a field that the API reads as an optional value. The field's
 *  own refusal names it, so a bad value answers the same message the server's
 *  field read answers. */
const optionalViews = (field: FieldSpec, kind: KindSpec) =>
  sameViews(v.optional(kind.value(kind.refusal(columnName(field.key)), field)));

/** The views that `build` gives for the API key of the field. */
const viewsAtApiKey = <View>(
  build: (key: string) => View,
  field: FieldSpec,
): View => build(columnName(field.key));
const atApiKey = bindFirst(viewsAtApiKey);

/** The views of one required text, cleaned the way its field reads. */
const requiredTextViews = (field: FieldSpec) =>
  textField(columnName(field.key), undefined, textClean(field));

/** The views of a question's display type, with the question form's refusal. */
const questionDisplayTypeViews = (key: string) =>
  picklistField(key, QUESTION_DISPLAY_TYPES, questionDisplayTypeError);

/** The values a select field offers. A select with no choices is a broken
 *  declaration, so it throws where the table loads. */
const choiceValues = (field: FieldSpec): [string, ...string[]] => {
  const message = `The select field ${field.key} declares no choices`;
  return firstOf(
    requireValue(field.choices, message).map(({ value }) => value),
    message,
  );
};

/** The largest number an optional count accepts: its declared `max`, or the
 *  largest whole number that JavaScript holds exactly. */
export const largestCount = (field: FieldSpec): number =>
  field.max ?? Number.MAX_SAFE_INTEGER;

/** The refusal of a time that is not a UTC instant of a real day. */
const utcInstantRefusal = (key: string) => `${key} ${UTC_INSTANT_MESSAGE}`;

const TIME: ValueForm = { form: "time" };

/** The facts most kinds share: an optional value that its rule checks, read
 *  from a form box that falls back to the declared default. A JSON `null`
 *  keeps the value, and a new row takes no first value. */
const PLAIN_VALUE = {
  bodyRead: "checked",
  capped: false,
  createValue: noValue,
  formRead: "orDefault",
  newRow: noValue,
  nullValue: keptAsIs,
  refusal: (key: string) => `${key} has an invalid value`,
  transferSkip: constant(false),
  view: optionalViews,
  wholeNumber: false,
} as const satisfies Omit<KindSpec, "docs" | "stored" | "value">;

/** A text that a JSON `null` empties. */
const EMPTIED_BY_NULL = { ...PLAIN_VALUE, nullValue: constant("") } as const;

/** A value that a JSON `null` empties, and that a new row takes from the
 *  declaration. */
const DECLARED_CHOICE = {
  ...EMPTIED_BY_NULL,
  newRow: declaredDefault,
} as const;

/** A text that a new row starts empty and that a JSON `null` empties. */
const EMPTY_TEXT = { ...EMPTIED_BY_NULL, newRow: constant("") } as const;

/** A value that can be absent: a new row and a JSON `null` give no value. */
const ABSENT_OR_VALUE = {
  ...PLAIN_VALUE,
  newRow: constant(null),
  nullValue: constant(null),
} as const;

/** A whole number that a field can leave out. `range` gives the smallest
 *  and the largest number that the docs name. */
const optionalWholeNumber = (
  range: (field: FieldSpec) => { max: number; min: number },
) =>
  ({
    ...ABSENT_OR_VALUE,
    docs: (field: FieldSpec): ValueForm => ({
      form: "or_null",
      of: { form: "whole_number_range", ...range(field) },
    }),
    formRead: "asSent",
    stored: stores<number | null>(),
  }) as const;

/** A text with no rule of its own, shown as text on the docs page. */
const ANY_TEXT = {
  docs: () => TEXT,
  stored: stores<string>(),
  value: (message: string | undefined) => v.string(message),
} as const;

/** A text that can be absent. */
const TEXT_OR_NONE = { stored: stores<string | null>() } as const;

/** A whole number that a new row takes from the declaration. */
const DECLARED_NUMBER = {
  ...PLAIN_VALUE,
  formRead: "wholeNumber",
  newRow: declaredDefault,
  stored: stores<number>(),
} as const;

/** A text that each create must supply and that holds more than white space.
 *  It takes the input length cap. */
const REQUIRED_TEXT = {
  ...PLAIN_VALUE,
  bodyRead: "requiredText",
  capped: true,
  docs: () => TEXT,
  formRead: "asSent",
  stored: stores<string>(),
  value: () => RequiredTextSchema,
  view: requiredTextViews,
} as const satisfies KindSpec;

/** Every field kind, one entry each. A new kind fails to compile until it
 *  has an entry. */
export const FIELD_KINDS = {
  contactFields: {
    ...DECLARED_CHOICE,
    docs: () => ({ form: "contact_fields" }),
    stored: stores<ListingFields>(),
    value: contactFieldsSchema,
  },
  count: {
    ...DECLARED_NUMBER,
    docs: (field) => ({ form: "whole_number", min: field.min ?? 0 }),
    value: (message, field) => integerAtLeast(field.min ?? 0, message),
    wholeNumber: true,
  },
  date: {
    ...PLAIN_VALUE,
    bodyRead: "date",
    docs: () => ({ form: "date" }),
    formRead: "calendarDate",
    stored: stores<string>(),
    value: () => IsoDateSchema,
    view: atApiKey(dateField),
  },
  datetime: {
    ...EMPTY_TEXT,
    docs: () => ({ form: "or_empty", of: TIME }),
    formRead: "localTime",
    refusal: utcInstantRefusal,
    stored: stores<string>(),
    // An undated listing stores "".
    value: (message) =>
      v.pipe(
        v.string(),
        v.check(
          (value) => value === "" || isUtcInstantOfRealDay(value),
          message ?? UTC_INSTANT_MESSAGE,
        ),
      ),
  },
  dayPrices: {
    ...PLAIN_VALUE,
    docs: () => ({ form: "day_prices" }),
    nullValue: constant({}),
    stored: stores<DayPrices>(),
    transferSkip: (value) => Object.keys(value as object).length === 0,
    value: jsonDayPricesSchema,
  },
  durationDays: {
    ...DECLARED_NUMBER,
    docs: () => ({
      form: "whole_number_range",
      max: MAX_DURATION_DAYS,
      min: 1,
    }),
    refusal: (key) =>
      `${key} must be a whole number from 1 to ${MAX_DURATION_DAYS}`,
    value: (message) =>
      v.pipe(
        integerAtLeast(1, message),
        v.maxValue(
          MAX_DURATION_DAYS,
          message ?? `must be at most ${MAX_DURATION_DAYS} days`,
        ),
      ),
  },
  listingType: {
    ...DECLARED_CHOICE,
    docs: () => ({ form: "one_of", names: ListingTypeSchema.options }),
    stored: stores<ListingType>(),
    value: (message) => v.picklist(ListingTypeSchema.options, message),
  },
  name: REQUIRED_TEXT,
  optionalCount: {
    ...optionalWholeNumber((field) => ({ max: largestCount(field), min: 0 })),
    value: (message, field) =>
      v.nullable(
        v.pipe(
          integerAtLeast(0, message),
          v.maxValue(largestCount(field), message),
        ),
      ),
  },
  optionalDatetime: {
    ...EMPTIED_BY_NULL,
    ...TEXT_OR_NONE,
    docs: () => ({ form: "or_null", of: TIME }),
    formRead: "optionalLocalTime",
    refusal: utcInstantRefusal,
    value: (message) =>
      noneOr(v.string(), isUtcInstantOfRealDay, message ?? UTC_INSTANT_MESSAGE),
  },
  optionalUrl: {
    ...ABSENT_OR_VALUE,
    ...TEXT_OR_NONE,
    capped: true,
    docs: () => ({ form: "or_null", of: TEXT }),
    formRead: "webAddress",
    value: (message) => noneOr(v.string(message), isWebAddress, message),
  },
  price: {
    ...PLAIN_VALUE,
    docs: () => ({ form: "price" }),
    formRead: "price",
    newRow: declaredDefault,
    stored: stores<number>(),
    value: (message) => integerAtLeast(0, message),
  },
  privateText: { ...EMPTY_TEXT, ...ANY_TEXT },
  questionAnswerLevel: {
    ...PLAIN_VALUE,
    docs: () => ({ form: "one_of", names: QUESTION_ANSWER_LEVELS }),
    refusal: (key) => `${key} must be booking, listing, or quantity`,
    stored: stores<QuestionAnswerLevel>(),
    value: (message) => v.picklist(QuestionAnswerLevelSchema.options, message),
  },
  questionDisplayType: {
    ...PLAIN_VALUE,
    docs: () => ({ form: "one_of", names: QUESTION_DISPLAY_TYPES }),
    stored: stores<QuestionDisplayType>(),
    value: () => QuestionDisplayTypeSchema,
    view: atApiKey(questionDisplayTypeViews),
  },
  rating: {
    ...optionalWholeNumber(() => ({ max: MAX_RATING, min: 1 })),
    value: (message) => noneOr(v.number(message), isRating, message),
  },
  recurringInterval: {
    ...DECLARED_CHOICE,
    createValue: constant(""),
    docs: () => ({
      form: "or_empty",
      of: { form: "one_of", names: RecurringIntervalSchema.options },
    }),
    stored: stores<RecurringIntervalChoice>(),
    value: () => RecurringIntervalChoiceSchema,
  },
  sealedText: REQUIRED_TEXT,
  select: {
    ...DECLARED_CHOICE,
    docs: (field) => ({ form: "one_of", names: choiceValues(field) }),
    stored: stores<string>(),
    value: (message, field) => v.picklist(choiceValues(field), message),
  },
  switch: {
    ...PLAIN_VALUE,
    createValue: (field) => field.default ?? false,
    docs: () => ({ form: "switch" }),
    formRead: "switch",
    newRow: (field) => field.default === true,
    stored: stores<boolean>(),
    value: (message) => v.boolean(message),
    view: atApiKey(switchField),
  },
  text: {
    ...EMPTIED_BY_NULL,
    ...ANY_TEXT,
    createValue: constant(""),
    view: atApiKey(optionalTextField),
  },
  weekdays: {
    ...PLAIN_VALUE,
    docs: () => ({
      form: "list_of",
      of: { form: "one_of", names: VALID_DAY_NAMES },
    }),
    formRead: "commaList",
    // A new list must not share the array of the declaration.
    newRow: (field) =>
      Array.isArray(field.default) ? [...field.default] : undefined,
    stored: stores<string[]>(),
    value: (message) => v.array(v.picklist(VALID_DAY_NAMES, message), message),
  },
} as const satisfies Record<FieldKind, KindSpec>;

/** The value each kind stores. */
export type StoredValue = {
  [Kind in FieldKind]: Exclude<(typeof FIELD_KINDS)[Kind]["stored"], undefined>;
};
