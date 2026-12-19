// effects: pure
/** Reusable value schemas and wire-view helpers shared by `FIELD_KINDS`. */

import * as v from "valibot";
import { columnName } from "#shared/column-names.ts";
import { markdownSource } from "#shared/markdown-source.ts";
import {
  type FieldMessage,
  type FieldPair,
  sameViews,
  trimText,
} from "#shared/rest/api-body-fields.ts";
import type { FieldKind, FieldSpec } from "#shared/rest/field-specs.ts";
import { commaParts } from "#shared/split.ts";
import { RecurringIntervalSchema } from "#shared/subscriptions/plan.ts";
import { isUtcInstantOfRealDay } from "#shared/validation/date-string.ts";
import { integerAtLeast } from "#shared/validation/number.ts";
import { transformedStringSchema } from "#shared/validation/string.ts";
import { isContactField } from "#types";

export type FieldOf<Kind extends FieldKind> = Extract<
  FieldSpec,
  { readonly kind: Kind }
>;

export const RECURRING_INTERVAL_CHOICES = [
  "",
  ...RecurringIntervalSchema.options,
] as const;

/** The `fields` column: a comma-separated list of valid contact-field names,
 *  so a typo ("fax") is a field error rather than a silently-dropped entry.
 *  The parse matches the booking form's own read of the same string. */
export const contactFieldsSchema = (
  message: FieldMessage = "must be a known contact field",
): v.GenericSchema<string> =>
  transformedStringSchema(
    message,
    commaParts,
    v.pipe(
      v.array(
        v.custom<string>(
          (value) => typeof value === "string" && isContactField(value),
          message,
        ),
      ),
      v.transform((parts) => parts.join(",")),
    ),
  );

/** The same rule for an update, where the caller can leave the column alone. */
export const optionalFieldsSchema = v.optional(contactFieldsSchema());

export const UTC_INSTANT_MESSAGE =
  "must be a UTC instant of a real calendar day";

/** The refusal of a time that is not a UTC instant of a real day. */
export const utcInstantRefusal = (key: string): string =>
  `${key} ${UTC_INSTANT_MESSAGE}`;

/** A UTC instant of a real calendar day, or empty string for an undated row. */
export const datetimeValue = (
  message?: FieldMessage,
): v.GenericSchema<string> => {
  const refusal = message ?? UTC_INSTANT_MESSAGE;
  return v.pipe(
    v.string(refusal),
    v.check((value) => value === "" || isUtcInstantOfRealDay(value), refusal),
  );
};

/** A datetime field on the JSON API accepts null to clear to "". */
export const datetimeViews = (
  field: FieldSpec,
): FieldPair<
  v.OptionalSchema<v.GenericSchema<string | null, string>, undefined>
> =>
  sameViews(
    v.optional(
      v.pipe(
        v.nullable(datetimeValue(utcInstantRefusal(columnName(field.key)))),
        v.transform((value) => value ?? ""),
      ),
    ),
  );

/** No value, or a value of the base rule that passes the check. */
export const noneOr = <Value>(
  base: v.GenericSchema<Value>,
  check: (value: Value) => boolean,
  message: FieldMessage | undefined,
): v.GenericSchema<Value | null> =>
  v.nullable(v.pipe(base, v.check(check, message)));

/** The clean one text field takes. Markdown keeps the indentation of its
 *  first line, because four spaces start a code block. */
export const textClean = (field: FieldSpec): ((text: string) => string) =>
  "markdown" in field && field.markdown === true ? markdownSource : trimText;

/** The largest number an optional count accepts: its declared `max`, or the
 *  largest whole number that JavaScript holds exactly. */
export const largestCount = (
  field: FieldOf<"count" | "optionalCount">,
): number => field.max ?? Number.MAX_SAFE_INTEGER;

/** Whole-number bounds declared on a `count` field. */
export const countBounds = (field: FieldSpec) => {
  const { min = 0, max } = field as FieldOf<"count">;
  return { max, min };
};

/** Whole number at least `min` and optionally at most `max`. */
export const wholeCount = (
  min: number,
  max: number | undefined,
  message?: FieldMessage,
): v.GenericSchema<number> => {
  const count = integerAtLeast(min, message);
  return max === undefined ? count : v.pipe(count, v.maxValue(max, message));
};
