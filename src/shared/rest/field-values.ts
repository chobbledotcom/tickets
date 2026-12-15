// effects: pure
/**
 * The one value rule of each field kind. The JSON API check, the API body
 * views, and the catalogue transfer schema all derive from `FIELD_KINDS`. So
 * the API, the form, and the import cannot accept different values for one
 * field.
 */

import * as v from "valibot";
import { columnName } from "#shared/column-names.ts";
import { FIELD_KINDS, type StoredValue } from "#shared/rest/field-kinds.ts";
import type {
  ByColumn,
  ByInputKey,
  FieldKind,
  FieldSpec,
  FieldSpecs,
} from "#shared/rest/field-specs.ts";

/** The value rule of one field. */
export const fieldValueSchema = (
  field: FieldSpec,
  message?: string,
): v.GenericSchema => FIELD_KINDS[field.kind].value(message, field);

/** True when the field's form box takes the whole-number rule, the same
 *  rule the API check applies to the body value. A price box reads a
 *  decimal amount, and the duration box has its own rule. */
export const isWholeNumberField = (field: {
  readonly kind: FieldKind;
}): boolean => FIELD_KINDS[field.kind].wholeNumber;

/** The message the JSON API answers when a field refuses its value. */
export const apiRefusal = (field: FieldSpec): string =>
  FIELD_KINDS[field.kind].refusal(columnName(field.key));

/** The create and update wire views each kind gives. Kinds that share the
 *  generic `optionalViews` builder erase their schema output to `unknown`, so
 *  recover the exact output type of that kind's own `value` schema here. */
type KindView<Kind extends FieldKind> = ReturnType<
  (typeof FIELD_KINDS)[Kind]["view"]
>;

type KindValueSchema<Kind extends FieldKind> = ReturnType<
  (typeof FIELD_KINDS)[Kind]["value"]
>;

type OptionalKindSchema<Kind extends FieldKind> = v.OptionalSchema<
  v.GenericSchema<unknown, v.InferOutput<KindValueSchema<Kind>>>,
  undefined
>;

type ApiViews = {
  [Kind in FieldKind]: unknown extends v.InferOutput<KindView<Kind>["create"]>
    ? {
        readonly create: OptionalKindSchema<Kind>;
        readonly update: OptionalKindSchema<Kind>;
      }
    : KindView<Kind>;
};

/** The wire views of every field, keyed by API key. */
type ApiFieldViews<Fields extends FieldSpecs> = ByColumn<Fields, ApiViews>;

/** The wire views of every field, ready for `apiBodyPair` and `idRow`. */
export const apiFieldsOf = <const Fields extends FieldSpecs>(
  fields: Fields,
): ApiFieldViews<Fields> =>
  // Each API key holds the views of its own field kind.
  Object.fromEntries(
    fields.map((field) => {
      const kind = FIELD_KINDS[field.kind];
      return [columnName(field.key), kind.view(field, kind)];
    }),
  ) as ApiFieldViews<Fields>;

/** The value each kind carries in a catalogue transfer. JSON keys are text,
 *  and weekdays carry the picklist's own day names. */
type TransferValue = Omit<StoredValue, "dayPrices" | "weekdays"> & {
  dayPrices: Record<string, number>;
  weekdays: v.InferOutput<KindValueSchema<"weekdays">>;
};

/** One transfer of the fields: a required field is always present. */
type TransferData<Fields extends FieldSpecs> = ByInputKey<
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
): v.GenericSchema<unknown, TransferData<Fields>> =>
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
