// effects: pure
/** Reads the stock item filters from a query string and names each fault. */

import { mapValues } from "@std/collections/map-values";
import * as v from "valibot";
import { mapNotNullish, unique } from "#fp";
import type { SelectedAttributeFilters } from "#shared/attribute-filter.ts";
import {
  codedAs,
  oneOfRule,
  type PageFaultWords,
  type ParamFault,
  type ParamSpec,
  paramFault,
  paramSpec,
  picklistOr,
  readParam,
  SingleTextParamSchema,
  singleOr,
} from "#shared/param-faults.ts";
import {
  EMPTY_STOCK_FILTERS,
  type StockItemFilterState,
  StockMeasuredFilterSchema,
  StockQuantityFilterSchema,
} from "#shared/stock/filters.ts";
import { KitReadinessKindSchema } from "#shared/stock/kit-rollup.ts";
import { StockItemStatusSchema } from "#shared/stock/machines.ts";
import {
  MAX_WEIGHT_G,
  StockItemKindSchema,
  TrackingModeSchema,
} from "#shared/stock/primitives.ts";
import {
  NonNegativeIntSchema,
  PositiveIntSchema,
} from "#shared/validation/number.ts";
import { parseOrNull } from "#shared/validation/parse.ts";

/** The kind of fault in one filter parameter. A page writes its own sentence
 *  for each kind. */
export type StockFilterErrorCode =
  | "attributes_off"
  | "choice"
  | "range"
  | "repeated"
  | "weight";

/** One refused filter parameter. */
export type StockFilterError = ParamFault<StockFilterErrorCode>;

/* jscpd:ignore-start -- static filter descriptor tables, not code */
/** The words of a page for a refused filter: the label of the control of each
 *  parameter, and the sentence of each kind of fault. An attribute parameter
 *  has no control in the form, so it takes one shared label. */
export const STOCK_FILTER_WORDS: PageFaultWords<StockFilterErrorCode> = {
  labelKeys: {
    include_sublocations: "stock.filter.sublocations",
    item_kind: "stock.item.kind",
    kit_state: "stock.kit.readiness",
    listing_id: "stock.item.listing",
    location_id: "stock.item.location",
    max_weight_g: "stock.filter.max_weight_g",
    measured: "stock.filter.measured",
    min_weight_g: "stock.filter.min_weight_g",
    q: "stock.filter.search",
    quantity: "stock.item.quantity",
    status: "stock.item.status",
    tracking_mode: "stock.item.tracking_mode",
  },
  looseLabelKey: "stock.filter.attribute",
  messageKeys: {
    attributes_off: "stock.filter.error.attributes_off",
    choice: "stock.filter.error.choice",
    range: "stock.filter.error.range",
    repeated: "stock.filter.error.repeated",
    weight: "stock.filter.error.weight",
  },
  values: { max: MAX_WEIGHT_G },
};
/* jscpd:ignore-end */

/** How to read one filter, and the value that it holds when it is refused. */
type FilterSpec<Value> = ParamSpec<Value, StockFilterErrorCode> & {
  readonly fallback: Value;
};

const ATTRIBUTE_PREFIX = "attribute_";
export const POSITIVE_WHOLE_NUMBER_RULE = "must be a positive whole number";
const WEIGHT_RULE = `must be a whole number from 0 to ${MAX_WEIGHT_G}`;

export const filterSpec = <Value>(
  spec: ParamSpec<Value, StockFilterErrorCode>,
  fallback: Value,
): FilterSpec<Value> => ({ ...spec, fallback });

/** One optional positive integer filter using `blank` when omitted or invalid. */
export const positiveIdFilter = <Blank extends null | undefined>(
  blank: Blank,
): FilterSpec<number | Blank> =>
  filterSpec(
    singleOr(PositiveIntSchema, POSITIVE_WHOLE_NUMBER_RULE, blank),
    blank,
  );

/** One optional picklist filter using `blank` when omitted or invalid. */
export const picklistFilter = <
  Option extends string,
  Blank extends null | undefined,
>(
  schema: v.PicklistSchema<readonly Option[], undefined>,
  blank: Blank,
): FilterSpec<Option | Blank> => filterSpec(picklistOr(schema, blank), blank);

/** One optional filter. A blank value turns the filter off. */
const optional = <Value>(
  spec: ParamSpec<Value | null, StockFilterErrorCode>,
): FilterSpec<Value | null> => filterSpec(spec, null);

const optionalPicklist = <Option extends string>(
  schema: v.PicklistSchema<readonly Option[], undefined>,
): FilterSpec<Option | null> => picklistFilter(schema, null);

const StatusesParamSchema = v.pipe(
  v.array(v.string()),
  v.transform((entries) =>
    entries
      .flatMap((entry) => entry.split(","))
      .map((token) => token.trim())
      .filter((token) => token !== ""),
  ),
  v.array(StockItemStatusSchema),
  v.transform((parsed) => {
    const valid = new Set(parsed);
    return StockItemStatusSchema.options.filter((status) => valid.has(status));
  }),
);

/** Parse `attribute_<id>` strictly in canonical decimal form so keys like
 *  `attribute_01` cannot alias `attribute_1`. */
const CanonicalAttributeKeySchema = v.pipe(
  v.string(),
  v.regex(/^attribute_[1-9]\d*$/),
  v.transform((key) => Number(key.slice(ATTRIBUTE_PREFIX.length))),
  v.safeInteger(),
);

const SublocationsSchema = v.picklist(["0", "1"]);
const PositiveIdSpec = positiveIdFilter(null);
const WeightSpec = optional(
  codedAs("weight")(
    singleOr(
      v.pipe(NonNegativeIntSchema, v.maxValue(MAX_WEIGHT_G)),
      WEIGHT_RULE,
      null,
    ),
  ),
);

const PARAM_SPECS = {
  includeSublocations: [
    "include_sublocations",
    filterSpec(
      paramSpec(
        v.pipe(
          picklistOr(SublocationsSchema, null).schema,
          v.transform((value) => value !== "0"),
        ),
        oneOfRule(SublocationsSchema),
      ),
      EMPTY_STOCK_FILTERS.includeSublocations,
    ),
  ],
  itemKind: ["item_kind", optionalPicklist(StockItemKindSchema)],
  kitState: ["kit_state", optionalPicklist(KitReadinessKindSchema)],
  listingId: ["listing_id", PositiveIdSpec],
  locationId: ["location_id", PositiveIdSpec],
  maxWeightG: ["max_weight_g", WeightSpec],
  measured: ["measured", optionalPicklist(StockMeasuredFilterSchema)],
  minWeightG: ["min_weight_g", WeightSpec],
  q: ["q", filterSpec(paramSpec(SingleTextParamSchema, ""), "")],
  quantity: ["quantity", optionalPicklist(StockQuantityFilterSchema)],
  statuses: [
    "status",
    filterSpec(
      paramSpec(StatusesParamSchema, oneOfRule(StockItemStatusSchema)),
      [],
    ),
  ],
  trackingMode: ["tracking_mode", optionalPicklist(TrackingModeSchema)],
} as const satisfies Record<
  keyof Omit<StockItemFilterState, "attributes">,
  readonly [string, FilterSpec<unknown>]
>;

const readFilter = <Value>(
  params: URLSearchParams,
  param: string,
  spec: FilterSpec<Value>,
): { readonly error: StockFilterError | null; readonly value: Value } => {
  const read = readParam(params, param, spec);
  return read.ok
    ? { error: null, value: read.value }
    : { error: read.error, value: spec.fallback };
};

const readAttributeFilters = (
  params: URLSearchParams,
  attributesEnabled: boolean,
): {
  readonly errors: readonly StockFilterError[];
  readonly value: SelectedAttributeFilters;
} => {
  const entries = [...params.entries()].filter(([key]) =>
    key.startsWith(ATTRIBUTE_PREFIX),
  );
  if (!attributesEnabled && entries.some(([, value]) => value.trim() !== "")) {
    return {
      errors: [
        paramFault(
          "attributes_off",
          "attribute",
          "filters need attributes turned on",
        ),
      ],
      value: new Map(),
    };
  }
  const read = unique(entries.map(([key]) => key)).map((key) => {
    const attributeId = parseOrNull(CanonicalAttributeKeySchema, key);
    if (attributeId === null) {
      return {
        error: paramFault("choice", key, "must name an attribute by its id"),
        pair: null,
      };
    }
    const { error, value } = readFilter(params, key, PositiveIdSpec);
    return {
      error,
      pair: value === null ? null : ([attributeId, value] as const),
    };
  });
  return {
    errors: mapNotNullish((entry: (typeof read)[number]) => entry.error)(read),
    value: new Map(
      mapNotNullish((entry: (typeof read)[number]) => entry.pair)(read),
    ),
  };
};

type FilterEntry = readonly [string, FilterSpec<unknown>];

/** Both the item page and the allocation API use the declared parameter order. */
export const readStockFilters = <Specs extends Record<string, FilterEntry>>(
  params: URLSearchParams,
  specs: Specs,
) => {
  const parsed = mapValues(specs, ([key, spec]: FilterEntry) =>
    readFilter(params, key, spec),
  );
  const values = mapValues(parsed, (entry) => entry.value) as {
    [Key in keyof Specs]: v.InferOutput<Specs[Key][1]["schema"]>;
  };
  const errors = mapNotNullish(
    (entry: (typeof parsed)[keyof typeof parsed]) => entry.error,
  )(Object.values(parsed));
  return { errors, values };
};

/** Parse all declared stock filter query parameters. Returns the parsed
 *  filter state and every fault, so each door can refuse the request. */
export const parseStockItemFilters = (
  params: URLSearchParams,
  options: { readonly attributesEnabled: boolean },
): {
  readonly errors: readonly StockFilterError[];
  readonly filters: StockItemFilterState;
} => {
  const attributes = readAttributeFilters(params, options.attributesEnabled);
  const { errors, values } = readStockFilters(params, PARAM_SPECS);
  const rangeError =
    values.minWeightG !== null &&
    values.maxWeightG !== null &&
    values.minWeightG > values.maxWeightG
      ? paramFault(
          "range",
          "min_weight_g",
          "cannot be greater than max_weight_g",
        )
      : null;
  return {
    errors: [
      ...errors,
      ...attributes.errors,
      ...(rangeError === null ? [] : [rangeError]),
    ],
    filters: { ...values, attributes: attributes.value },
  };
};
