// effects: pure
/**
 * Build a form field's `options` list from a valibot picklist schema. Select
 * and checkbox choices come directly from the schema's `.options`, the same
 * source of truth as the type and runtime guard. No parallel list can drift
 * out of sync. Adding a schema member surfaces it in the form once its
 * translation exists.
 *
 * The caller gives the label of each value. A form reads the catalog label.
 * A field declaration keeps the catalog key. `CONTACT_FIELDS` in
 * `shared/types.ts` is the exemplar this generalises.
 */

import { t } from "#i18n";
import type { AdminFeatureKey } from "#shared/admin-features.ts";
import type { ChoiceOptions } from "#shared/forms/field.ts";
import { firstOf } from "#shared/required-value.ts";

/** A valibot picklist: the choices a field offers. */
type Picklist<TValue extends string> = {
  readonly options: readonly [TValue, ...TValue[]];
};

/** The schema's choices, each with the label that `labelOf` gives. */
export const picklistOptions = <TValue extends string>(
  schema: Picklist<TValue>,
  labelOf: (value: TValue) => string,
  featureOf?: (value: TValue) => AdminFeatureKey | undefined,
): ChoiceOptions<TValue> =>
  firstOf(
    schema.options.map((value) => {
      const label = labelOf(value);
      const feature = featureOf?.(value);
      return feature === undefined
        ? { label, value }
        : { feature, label, value };
    }),
    "A picklist must declare at least one choice",
  );

/** The translated catalog label of one picklist value. */
export const catalogLabel =
  (labelKeyPrefix: string) =>
  (value: string): string =>
    t(`${labelKeyPrefix}.${value}`);

/** The catalog key of one picklist value. */
export const keyedLabel =
  (labelKeyPrefix: string) =>
  (value: string): string =>
    `${labelKeyPrefix}.${value}`;

/** A blank first choice, then the schema's choices, so nothing is picked
 * until the person picks. */
export const blankThenPicklistOptions = <TValue extends string>(
  blankLabel: string,
  schema: Picklist<TValue>,
  labelKeyPrefix: string,
): ChoiceOptions<"" | TValue> => [
  { label: blankLabel, value: "" },
  ...picklistOptions(schema, catalogLabel(labelKeyPrefix)),
];
