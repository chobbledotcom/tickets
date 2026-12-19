// effects: pure
/** The reads every declared field takes: projecting a validated JSON body,
 *  reading a checked form, and extracting a stored row for catalogue transfer. */

import { columnName } from "#shared/column-names.ts";
import { normalizeDatetime } from "#shared/dates.ts";
import { definedValuesBy } from "#shared/defined-values.ts";
import { FIELD_KINDS, type FormReadName } from "#shared/rest/field-kinds.ts";
import {
  byFieldKey,
  type ClosedFields,
  declaredDefault,
  definedByFieldKey,
  type FieldSpec,
  type FieldSpecs,
  type FieldsInput,
  type FieldsStored,
} from "#shared/rest/field-specs.ts";
import { type AsyncResult, okResult, type Result } from "#shared/result.ts";
import { commaParts } from "#shared/split.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";
import { parseOptionalMinorUnits } from "#shared/validation/money.ts";

/** The value a field keeps when a validated body leaves it out. An update
 *  keeps the stored value, and a create takes the create value of its kind. */
const keptValue = (field: FieldSpec, stored: object | null): unknown => {
  const kept =
    stored === null
      ? undefined
      : (stored as Record<string, unknown>)[field.key];
  const value = kept ?? FIELD_KINDS[field.kind].createValue(field);
  return field.kind === "date" && stored !== null
    ? parseDateStringOrThrow(
        value as string,
        `${columnName(field.key)} fallback`,
      )
    : value;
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
  orDefault: (value, field) => value ?? declaredDefault(field),
  price: (value, field) => {
    // The page draws the declared default in an optional price box, and a
    // required box that is blank is refused before this read runs. A box with
    // no default and no value means the read and the form disagree.
    const amount =
      value === ""
        ? declaredDefault(field)
        : parseOptionalMinorUnits(value as string);
    if (amount === null || amount === undefined) {
      throw new Error(`The ${field.key} form box holds no price`);
    }
    return amount;
  },
  switch: (value) => value === "1",
  webAddress: (value) => value || null,
  wholeNumber: wholeNumberBox,
};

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

/** Project one already-validated JSON body into the camelCase write input the
 *  fields declare. Every supplied key is already validated and transformed by
 *  its field's Valibot schema. An omitted key keeps its stored value on update
 *  (or its kind's create default on create). */
export const projectBodyFields = <const Fields extends FieldSpecs>(
  fields: Fields,
  parsedBody: Record<string, unknown>,
  stored: object | null,
): FieldsInput<Fields> =>
  asInput<Fields>(
    fields.map((field) => {
      const supplied = parsedBody[columnName(field.key)];
      return [
        field.key,
        supplied !== undefined ? supplied : keptValue(field, stored),
      ] as const;
    }),
  );

/** A field that every writer can set. */
export type OpenField = FieldSpec & {
  readonly feature?: never;
  readonly lockedFor?: never;
};

/** No field of an open record is closed to any writer. */
const NOTHING_CLOSED: ClosedFields = new Map();

/** The create and update mappers a record's JSON API takes. */
export const bodyMappers = <const Fields extends readonly OpenField[]>(
  fields: Fields,
) => ({
  toCreateInput: (body: Record<string, unknown>) =>
    okResult(projectBodyFields(fields, body, null)),
  toUpdateInput: (
    body: Record<string, unknown>,
    stored: FieldsStored<Fields>,
  ) => okResult(projectBodyFields(fields, body, stored)),
});

/** Create and update mappers for a slugged record over an open field list.
 *  Each mapper projects the validated fields, resolves the slug, and strips
 *  `slug_index`. */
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
  ) => AsyncResult<Input>,
) => {
  const map = async (
    body: Body,
    existing: Row | null,
  ): Promise<Result<Input>> => {
    const values = projectBodyFields(fields, body, existing);
    const slug =
      existing === null
        ? (await generateSlug()).slug
        : (body.slug ?? existing.slug);
    return build({ ...values, slug }, body, existing);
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
  (values: Record<Fields[number]["key"], unknown>): FieldsInput<Fields> =>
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
