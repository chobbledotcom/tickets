// effects: pure
/** The stock location fields: the write input, the API bodies, the JSON body
 *  read, and the form derive from this one list. A weight is in grams, a
 *  length in millimetres, and a volume in cubic centimetres, all as whole
 *  numbers. */

import type { FieldsInput, FormField } from "#shared/rest/field-specs.ts";
import {
  MAX_DIMENSION_MM,
  MAX_WEIGHT_G,
  StockLocationKindSchema,
} from "#shared/stock/primitives.ts";
import {
  keyedLabel,
  picklistOptions,
} from "#templates/fields/picklist-options.ts";

/** One optional length of the space inside a location. */
const innerLength = <Key extends string>(key: Key, label: string) =>
  ({
    key,
    kind: "optionalCount",
    label,
    max: MAX_DIMENSION_MM,
  }) as const;

export const STOCK_LOCATION_FIELDS = [
  {
    hint: "stock.location.code_hint",
    key: "code",
    kind: "sealedText",
    label: "stock.location.code",
    max: 32,
    placeholder: "stock.location.code_placeholder",
  },
  { key: "name", kind: "name", label: "common.name" },
  {
    choices: picklistOptions(
      StockLocationKindSchema,
      keyedLabel("stock.location_kind"),
    ),
    default: "bin",
    invalidMessageKey: "stock.location.kind_invalid",
    key: "kind",
    kind: "select",
    label: "stock.location.kind",
  },
  {
    hint: "stock.location.parent_hint",
    key: "parentPath",
    kind: "text",
    label: "stock.location.parent",
    required: false,
  },
  {
    key: "notes",
    kind: "privateText",
    label: "stock.location.notes",
    required: false,
  },
  {
    key: "maxWeightG",
    kind: "optionalCount",
    label: "stock.location.max_weight_g",
    max: MAX_WEIGHT_G,
  },
  innerLength("innerLengthMm", "stock.location.inner_length_mm"),
  innerLength("innerWidthMm", "stock.location.inner_width_mm"),
  innerLength("innerHeightMm", "stock.location.inner_height_mm"),
  {
    hint: "stock.location.max_volume_hint",
    key: "maxVolumeCm3",
    kind: "optionalCount",
    label: "stock.location.max_volume_cm3",
  },
] as const satisfies readonly FormField[];

/** What a write of a stock location sets. */
export type StockLocationFieldsInput = FieldsInput<
  typeof STOCK_LOCATION_FIELDS
>;
