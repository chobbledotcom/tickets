/** The reads every declared field takes: from a JSON body, from a checked
 *  form, and from a stored row into a catalogue transfer. */

import * as v from "valibot";
import { columnName } from "#shared/column-names.ts";
import { normalizeDatetime } from "#shared/dates.ts";
import { definedValuesBy } from "#shared/defined-values.ts";
import { markdownSource } from "#shared/markdown-source.ts";
import { paramFault, type Refusal } from "#shared/param-faults.ts";
import {
  optionalDateString,
  requireDateString,
  writeRequiredText,
} from "#shared/rest/crud-parsers.ts";
import {
  type BodyReadName,
  FIELD_KINDS,
  type FormReadName,
  textClean,
} from "#shared/rest/field-kinds.ts";
import {
  apiClosedFields,
  byFieldKey,
  type ClosedFields,
  closedFieldErrorOrNull,
  definedByFieldKey,
  type FieldSpec,
  type FieldSpecs,
  type FieldsInput,
  type FieldsStored,
} from "#shared/rest/field-specs.ts";
import { apiRefusal, fieldValueSchema } from "#shared/rest/field-values.ts";
import {
  type AsyncResult,
  errorResult,
  okResult,
  parseEach,
  type Result,
} from "#shared/result.ts";
import { normalizeSlug } from "#shared/slug.ts";
import { commaParts } from "#shared/split.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";
import { parseOptionalMinorUnits } from "#shared/validation/money.ts";

/** Read the value one JSON write stores. A create reads the supplied value.
 *  An update without a supplied value keeps the stored one. */
type BodyRead = (
  field: FieldSpec,
  body: Record<string, unknown>,
  stored: unknown,
) => Result<unknown, Refusal>;

/** Read one required text. An update without a text keeps the stored one. */
const requiredTextRead: BodyRead = (field, body, stored) => {
  const key = columnName(field.key);
  const text = body[key];
  return text === undefined || typeof text === "string"
    ? writeRequiredText(key, text, stored as string | null, textClean(field))
    : errorResult(paramFault("text", key, "must be a string"));
};

/** The value a field keeps when the body gives none. An update keeps the
 *  stored value, and a create takes the create value of its kind. */
const keptValue = (field: FieldSpec, stored: unknown): unknown =>
  stored ?? FIELD_KINDS[field.kind].createValue(field);

/** The value rule of one Markdown field, which declares a text kind. Four
 *  spaces start a code block, so the indentation of the first line stays. The
 *  blank lines before the text and the white space after it go. */
const markdownValueSchema = v.pipe(v.string(), v.transform(markdownSource));

/** Read one supplied value through the field's value rule. A JSON `null`
 *  writes the null value of the field's kind. */
const checkedRead: BodyRead = (field, body, stored) => {
  const value = body[columnName(field.key)];
  if (value === undefined) return okResult(keptValue(field, stored));
  if (value === null) {
    return okResult(
      FIELD_KINDS[field.kind].nullValue(keptValue(field, stored)),
    );
  }
  if (field.markdown === true) {
    const markdown = v.safeParse(markdownValueSchema, value);
    if (!markdown.success) return errorResult(apiRefusal(field));
    return okResult(markdown.output);
  }
  return v.is(fieldValueSchema(field), value)
    ? okResult(value)
    : errorResult(apiRefusal(field));
};

/** The function of each body read that a kind names. */
const BODY_READS: Record<BodyReadName, BodyRead> = {
  checked: checkedRead,
  date: (field, body, stored) =>
    stored === null
      ? requireDateString(body, columnName(field.key))
      : optionalDateString(body, columnName(field.key), stored as string),
  requiredText: requiredTextRead,
};

/** A whole number a shown box must carry. The form's own check refuses a
 *  blank box, so a missing value means the read and the form disagree. */
const wholeNumberBox = (value: unknown, field: FieldSpec): number => {
  if (typeof value === "number") return value;
  throw new Error(`The ${field.key} form box holds no count`);
};

/** A local time box as the stored UTC time. An empty box stays empty. */
const formTime = (value: unknown, field: FieldSpec): string =>
  value === "" ? "" : normalizeDatetime(value as string, field.key);

/** The function of each form read that a kind names. A switch box sends
 *  "1" when it is on. A price box holds an amount in major units, and its
 *  own check refused anything else. A blank price box stores the declared
 *  default. A time box holds a local time. A count box must not be blank.
 *  Its own check refused a blank before this read runs. */
const FORM_READS: Record<
  FormReadName,
  (value: unknown, field: FieldSpec) => unknown
> = {
  asSent: (value) => value,
  calendarDate: (value, field) =>
    parseDateStringOrThrow(value as string, `the ${field.key} form box`),
  commaList: (value) => commaParts(value as string),
  localTime: formTime,
  optionalLocalTime: (value, field) => formTime(value, field) || null,
  orDefault: (value, field) => value ?? field.default,
  price: (value, field) => {
    // The page draws the declared default in an optional price box, and a
    // required box that is blank is refused before this read runs. A box with
    // no default and no value means the read and the form disagree.
    const amount =
      value === "" ? field.default : parseOptionalMinorUnits(value as string);
    if (amount === null || amount === undefined) {
      throw new Error(`The ${field.key} form box holds no price`);
    }
    return amount;
  },
  switch: (value) => value === "1",
  webAddress: (value) => value || null,
  wholeNumber: wholeNumberBox,
};

/** The body read of the field's kind. */
const bodyRead = (field: FieldSpec): BodyRead =>
  BODY_READS[FIELD_KINDS[field.kind].bodyRead];

/** The value that one checked form box stores. */
const formValue = (value: unknown, field: FieldSpec): unknown =>
  FORM_READS[FIELD_KINDS[field.kind].formRead](value, field);

/** Key each value that a field read by its input name. A field that read no
 *  value is left out, so a write keeps its stored value or column default. */
const asInput = <Fields extends FieldSpecs>(
  values: readonly (readonly [string, unknown])[],
): FieldsInput<Fields> =>
  // Each entry is the value its own kind read.
  definedValuesBy(
    values,
    ([key]) => key,
    ([, value]) => value,
  ) as FieldsInput<Fields>;

/** One JSON write: the body, and the stored row or null on create. */
type BodyWrite = readonly [
  body: Record<string, unknown>,
  stored: object | null,
];

/** Read one field of a JSON write. A create must supply a required field. */
const fieldOfBody = (
  field: FieldSpec,
  ...[body, stored]: BodyWrite
): Result<unknown, Refusal> => {
  if (stored === null) {
    const key = columnName(field.key);
    return field.required && (body[key] ?? null) === null
      ? errorResult(paramFault("required", key, "is required"))
      : bodyRead(field)(field, body, null);
  }
  // A stored row holds a field for each of its declared fields.
  const kept = (stored as Record<string, unknown>)[field.key];
  return bodyRead(field)(field, body, kept);
};

/** Read one JSON write into the input the fields declare. A closed field
 *  that the body supplies answers first. Then the first field that refuses
 *  answers. `stored` is null on create. A key that holds no value is absent,
 *  whatever the parsed body carries. */
export const readBody = <Fields extends FieldSpecs>(
  fields: Fields,
  body: Record<string, unknown>,
  stored: object | null,
  closed: ClosedFields,
): Result<FieldsInput<Fields>, Refusal> => {
  const supplied = Object.entries(body)
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key);
  const refusal = closedFieldErrorOrNull(apiClosedFields(closed), supplied);
  if (refusal !== null) return errorResult(refusal);
  const read = parseEach((field: Fields[number]) => {
    const value = fieldOfBody(field, body, stored);
    return value.ok ? okResult([field.key, value.value] as const) : value;
  })(fields);
  return read.ok ? okResult(asInput<Fields>(read.value)) : read;
};

/** A field that every writer can set. */
export type OpenField = FieldSpec & { feature?: never; lockedFor?: never };

/** No field of an open record is closed to any writer. */
const NOTHING_CLOSED: ClosedFields = new Map();

/** Read one JSON write of a record whose every field is open. The read does
 *  not need to know the writer. */
export const readOpenBody = <const Fields extends readonly OpenField[]>(
  fields: Fields,
  ...write: BodyWrite
): Result<FieldsInput<Fields>, Refusal> =>
  readBody(fields, ...write, NOTHING_CLOSED);

/** The create and update mappers a record's JSON API takes. */
export const bodyMappers = <const Fields extends readonly OpenField[]>(
  fields: Fields,
) => ({
  toCreateInput: (body: Record<string, unknown>) =>
    readOpenBody(fields, body, null),
  toUpdateInput: (
    body: Record<string, unknown>,
    stored: FieldsStored<Fields>,
  ) => readOpenBody(fields, body, stored),
});

/** Create and update mappers for a slugged record over an open field list.
 *  Each mapper reads the fields, resolves the slug, and strips `slug_index`. */
export const sluggedBodyMappers = <
  const Fields extends readonly OpenField[],
  Body extends { slug?: string | undefined } & Record<string, unknown>,
  Row extends FieldsStored<Fields> & { slug: string },
  Input,
>(
  fields: Fields,
  generateSlug: () => Promise<{ slug: string }>,
  build: (
    values: FieldsInput<Fields> & { slug: string },
    body: Body,
    existing: Row | null,
  ) => AsyncResult<Input, Refusal>,
) => {
  const map = async (
    body: Body,
    existing: Row | null,
  ): Promise<Result<Input, Refusal>> => {
    const read = readOpenBody(fields, body, existing);
    if (!read.ok) return read;
    const slug =
      existing === null
        ? (await generateSlug()).slug
        : body.slug !== undefined
          ? normalizeSlug(body.slug)
          : existing.slug;
    return build({ ...read.value, slug }, body, existing);
  };
  return {
    stripKeys: ["slug_index"] as const,
    toCreateInput: (body: Body) => map(body, null),
    toUpdateInput: (body: Body, existing: Row) => map(body, existing),
  };
};

/** Read the fields that one checked form showed. A field the page did not
 *  show is left out, so the write keeps its stored value or column
 *  default. */
export const formFieldsInput = <const Fields extends FieldSpecs>(
  fields: Fields,
  values: object,
  shown: ReadonlySet<string>,
): FieldsInput<Fields> =>
  // Each entry is the value its own kind read from its own box.
  asInput<Fields>(
    fields
      .filter((field) => shown.has(field.key))
      .map((field) => [
        field.key,
        formValue((values as Record<string, unknown>)[field.key], field),
      ]),
  );

/** The declared field keys of the boxes one form page shows. `extra` names
 *  the declared keys that the page shows outside its form definition. */
export const shownFieldKeys = (
  fields: FieldSpecs,
  boxes: readonly { readonly name: string; readonly visible?: boolean }[],
  extra: readonly string[],
): ReadonlySet<string> => {
  const shownBoxes = new Set([
    ...boxes.filter((box) => box.visible !== false).map((box) => box.name),
    ...extra,
  ]);
  return new Set(
    fields.map((field) => field.key).filter((key) => shownBoxes.has(key)),
  );
};

/** The first declared key that a form sends although its page did not show
 *  the box. Null means the form sends only boxes its page showed. */
export const unshownFieldOrNull = (
  fields: FieldSpecs,
  submittedKeys: readonly string[],
  shown: ReadonlySet<string>,
): string | null =>
  fields
    .map((field) => field.key)
    .find((key) => submittedKeys.includes(key) && !shown.has(key)) ?? null;

/** Read one checked form into the input the fields declare. */
export const formInput =
  <const Fields extends FieldSpecs>(fields: Fields) =>
  (values: Record<Fields[number]["key"], string>): FieldsInput<Fields> =>
    asInput<Fields>(
      Object.entries(
        byFieldKey(fields, (field) =>
          formValue(values[field.key as Fields[number]["key"]], field),
        ),
      ),
    );

/** The transfer values of one stored row, keyed by input name. `withheld`
 *  names the fields the reader cannot see or set. A record whose every field
 *  is open withholds none. */
export const transferValues = <const Fields extends FieldSpecs>(
  fields: Fields,
  row: object,
  withheld: ClosedFields = NOTHING_CLOSED,
): Record<string, unknown> =>
  definedByFieldKey(fields, (field) => {
    // A stored row holds a field for each of its declared fields.
    const value = (row as Record<string, unknown>)[field.key];
    return withheld.has(field.key) ||
      value === undefined ||
      FIELD_KINDS[field.kind].transferSkip(value)
      ? undefined
      : value;
  });
