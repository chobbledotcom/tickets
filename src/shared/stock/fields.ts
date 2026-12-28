// effects: pure
/** The stock fields of a location and of an item. The write input, the API
 *  bodies, the JSON body read, and the form of each derive from its one
 *  list. A weight is in grams, a length in millimetres, and a volume in
 *  cubic centimetres, all as whole numbers. */

import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import type {
  FieldsInput,
  FormField,
  ShownField,
} from "#shared/rest/field-specs.ts";
import {
  keyedLabel,
  picklistOptions,
} from "#templates/fields/picklist-options.ts";
import {
  MAX_DIMENSION_MM,
  MAX_STOCK_QUANTITY,
  MAX_STOCK_SKU_LENGTH,
  MAX_WEIGHT_G,
  STOCK_ITEM_DEFAULTS,
  StockItemKindSchema,
  StockLocationKindSchema,
  TrackingModeSchema,
} from "./primitives.ts";

/** The fieldset of the boxes that say what the location is and where. */
const DETAILS = "stock.location.section.details";
/** The fieldset of the boxes that say how much the location holds. */
const LIMITS = "stock.location.section.limits";

/** The builder of an optional length in millimetres, for the boxes of one
 *  fieldset. */
const lengthIn =
  <Section extends string>(section: Section) =>
  <Key extends string>(key: Key, label: string) =>
    ({
      key,
      kind: "optionalCount",
      label,
      max: MAX_DIMENSION_MM,
      section,
    }) as const;

/** One optional length of the space inside a location. */
const innerLength = lengthIn(LIMITS);

/* jscpd:ignore-start -- static data, not code */

export const STOCK_LOCATION_FIELDS = [
  {
    hint: "stock.location.code_hint",
    key: "code",
    kind: "sealedText",
    label: "stock.location.code",
    maxLength: 32,
    placeholder: "stock.location.code_placeholder",
    section: DETAILS,
  },
  { key: "name", kind: "name", label: "common.name", section: DETAILS },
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
    section: DETAILS,
  },
  {
    hint: "stock.location.parent_hint",
    key: "parentPath",
    kind: "text",
    label: "stock.location.parent",
    maxLength: MAX_INPUT_LENGTH,
    required: false,
    section: DETAILS,
  },
  {
    key: "notes",
    kind: "privateText",
    label: "stock.location.notes",
    maxLength: MAX_TEXTAREA_LENGTH,
    required: false,
    section: DETAILS,
  },
  {
    key: "maxWeightG",
    kind: "optionalCount",
    label: "stock.location.max_weight_g",
    max: MAX_WEIGHT_G,
    section: LIMITS,
  },
  innerLength("innerLengthMm", "stock.location.inner_length_mm"),
  innerLength("innerWidthMm", "stock.location.inner_width_mm"),
  innerLength("innerHeightMm", "stock.location.inner_height_mm"),
  {
    hint: "stock.location.max_volume_hint",
    key: "maxVolumeCm3",
    kind: "optionalCount",
    label: "stock.location.max_volume_cm3",
    section: LIMITS,
  },
] as const satisfies readonly FormField[];

/* jscpd:ignore-end */

/** What a write of a stock location sets. */
export type StockLocationFieldsInput = FieldsInput<
  typeof STOCK_LOCATION_FIELDS
>;

/** The fieldset of the boxes that say what the item is. */
const ITEM_DETAILS = "stock.item.section.details";
/** The fieldset of the boxes that say where the item is and how many. */
const ITEM_PLACE = "stock.item.section.place";
/** The fieldset of the boxes that hold the weight and the size. */
const ITEM_MEASURES = "stock.item.section.measures";

/** One optional length of one side of an item. */
const itemLength = lengthIn(ITEM_MEASURES);

/* jscpd:ignore-start -- static data, not code */
/** The fields of a stock item. `locationId` holds the id of a location, and
 *  the form draws it as a list of paths. */
export const STOCK_ITEM_FIELDS = [
  {
    hint: "stock.item.sku_hint",
    key: "sku",
    kind: "sealedText",
    label: "stock.item.sku",
    maxLength: MAX_STOCK_SKU_LENGTH,
    placeholder: "stock.item.sku_placeholder",
    section: ITEM_DETAILS,
  },
  { key: "name", kind: "name", label: "common.name", section: ITEM_DETAILS },
  {
    choices: picklistOptions(
      StockItemKindSchema,
      keyedLabel("stock.item_kind"),
    ),
    default: STOCK_ITEM_DEFAULTS.itemKind,
    invalidMessageKey: "stock.item.kind_invalid",
    key: "itemKind",
    kind: "select",
    label: "stock.item.kind",
    section: ITEM_DETAILS,
  },
  {
    key: "poolId",
    kind: "optionalCount",
    label: "stock.item.pool",
    min: 1,
    section: ITEM_DETAILS,
  },
  {
    key: "description",
    kind: "privateText",
    label: "stock.item.description",
    markdown: true,
    maxLength: MAX_TEXTAREA_LENGTH,
    required: false,
    section: ITEM_DETAILS,
  },
  {
    key: "locationId",
    kind: "count",
    label: "stock.item.location",
    min: 1,
    required: true,
    section: ITEM_PLACE,
  },
  {
    choices: picklistOptions(
      TrackingModeSchema,
      keyedLabel("stock.tracking_mode"),
    ),
    default: STOCK_ITEM_DEFAULTS.trackingMode,
    invalidMessageKey: "stock.item.tracking_invalid",
    key: "trackingMode",
    kind: "select",
    label: "stock.item.tracking_mode",
    section: ITEM_PLACE,
  },
  {
    default: STOCK_ITEM_DEFAULTS.quantity,
    hint: "stock.item.quantity_hint",
    key: "quantity",
    kind: "count",
    label: "stock.item.quantity",
    max: MAX_STOCK_QUANTITY,
    section: ITEM_PLACE,
  },
  {
    key: "weightG",
    kind: "optionalCount",
    label: "stock.item.weight_g",
    max: MAX_WEIGHT_G,
    section: ITEM_MEASURES,
  },
  itemLength("lengthMm", "stock.item.length_mm"),
  itemLength("widthMm", "stock.item.width_mm"),
  itemLength("heightMm", "stock.item.height_mm"),
] as const satisfies readonly FormField[];

export const STOCK_POOL_FIELDS = [
  {
    header: "common.name",
    key: "name",
    kind: "name",
    label: "stock.pool.name",
    placeholder: "stock.pool.name_placeholder",
  },
] as const satisfies readonly ShownField[];

/* jscpd:ignore-end */

/** What a write of a stock item sets. */
export type StockItemFieldsInput = FieldsInput<typeof STOCK_ITEM_FIELDS>;
export type StockPoolFieldsInput = FieldsInput<typeof STOCK_POOL_FIELDS>;
