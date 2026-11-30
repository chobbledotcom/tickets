/**
 * The length cap of each declared field, and the one check that refuses a
 * write past it. A name, a sealed text, and a web address take the input
 * limit from their kind. A field can declare its own `max` in place of the
 * cap of its kind. Both doors of a record run the check, and the form box reads the same cap.
 */

import { t } from "#i18n";
import { type CappedText, tooLongErrorOrNull } from "#shared/forms/text-cap.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import type {
  FieldKind,
  FieldSpec,
  FieldSpecs,
} from "#shared/rest/field-specs.ts";

/** The cap each kind gives a field. Null means the kind has no cap. */
/* jscpd:ignore-start -- static data, not code */
const KIND_CAPS: Record<FieldKind, number | null> = {
  contactFields: null,
  count: null,
  date: null,
  datetime: null,
  dayPrices: null,
  durationDays: null,
  listingType: null,
  name: MAX_INPUT_LENGTH,
  optionalDatetime: null,
  optionalUrl: MAX_INPUT_LENGTH,
  price: null,
  privateText: null,
  questionDisplayType: null,
  rating: null,
  recurringInterval: null,
  sealedText: MAX_INPUT_LENGTH,
  switch: null,
  text: null,
  weekdays: null,
};
/* jscpd:ignore-end */

/** The length cap of one field. Null means the field has no cap. */
export const fieldCapOrNull = (field: FieldSpec): number | null =>
  field.max ?? KIND_CAPS[field.kind];

/** The name of a named record that declares no field list. */
export const NAME_FIELD = {
  key: "name",
  kind: "name",
  label: "common.name",
} as const satisfies FieldSpec;

/** The text that one write gives a capped field, with the cap and the
 *  label. A field with no cap, or one the write leaves out, gives no
 *  entry. */
const cappedFieldText = (
  values: ReadonlyMap<string, unknown>,
  field: FieldSpec,
): readonly CappedText[] => {
  const max = fieldCapOrNull(field);
  const text = values.get(field.key);
  if (max === null || typeof text !== "string") return [];
  if (field.label === undefined) {
    throw new Error(`The field ${field.key} has a length cap but no label`);
  }
  return [{ label: t(field.label), max, text }];
};

/** The refusal of the first field whose text is past its cap. Null means
 *  each text fits. */
export const fieldsTooLongErrorOrNull = (
  fields: FieldSpecs,
  input: object,
): string | null => {
  const values = new Map<string, unknown>(Object.entries(input));
  return tooLongErrorOrNull(
    fields.flatMap((field) => cappedFieldText(values, field)),
  );
};
