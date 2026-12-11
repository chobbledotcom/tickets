// effects: pure
/** Reads the stock item filters from a query string and names each fault. */

import { mapValues } from "@std/collections";
import * as v from "valibot";
import { compact } from "#fp";
import type { SelectedAttributeFilters } from "#shared/attribute-filter.ts";
import {
  EMPTY_STOCK_FILTERS,
  type StockItemFilterState,
  StockMeasuredFilterSchema,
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

/** One refused filter parameter. `message` is the sentence for an API
 *  caller, in the names of the query parameters. */
export type StockFilterError = {
  readonly code: StockFilterErrorCode;
  readonly message: string;
  readonly param: string;
};

type ParamSpec<Value> = {
  readonly code: StockFilterErrorCode;
  readonly fallback: Value;
  readonly rule: string;
  readonly schema: v.GenericSchema<string[], Value>;
};

const filterError = (
  code: StockFilterErrorCode,
  param: string,
  rule: string,
): StockFilterError => ({ code, message: `${param} ${rule}`, param });

const ATTRIBUTE_PREFIX = "attribute_";
const POSITIVE_ID_RULE = "must be a positive whole number";
const WEIGHT_RULE = `must be a whole number from 0 to ${MAX_WEIGHT_G}`;

type StringPicklist = v.PicklistSchema<readonly string[], undefined>;

const oneOf = (schema: StringPicklist): string =>
  `must be one of: ${schema.options.join(", ")}`;

/** A parameter that can appear at most once, trimmed. */
const SingleTextParamSchema = v.pipe(
  v.array(v.string()),
  v.maxLength(1),
  v.transform((values) => (values[0] ?? "").trim()),
);

const paramSpec = <Value>(
  schema: v.GenericSchema<string[], Value>,
  fallback: Value,
  rule: string,
  code: StockFilterErrorCode = "choice",
): ParamSpec<Value> => ({ code, fallback, rule, schema });

/** One optional single-value parameter. A blank value turns the filter off. */
const optionalSingle = <Value>(
  schema: v.GenericSchema<string, Value>,
  rule: string,
  code: StockFilterErrorCode = "choice",
): ParamSpec<Value | null> =>
  paramSpec(
    v.pipe(
      SingleTextParamSchema,
      v.union([
        v.pipe(
          v.literal(""),
          v.transform(() => null),
        ),
        schema,
      ]),
    ),
    null,
    rule,
    code,
  );

const optionalPicklist = <Option extends string>(
  schema: v.PicklistSchema<readonly Option[], undefined>,
): ParamSpec<Option | null> =>
  optionalSingle(
    v.custom<Option>((raw) => v.is(schema, raw)),
    oneOf(schema),
  );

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
const PositiveIdSpec = optionalSingle(PositiveIntSchema, POSITIVE_ID_RULE);
const WeightSpec = optionalSingle(
  v.pipe(NonNegativeIntSchema, v.maxValue(MAX_WEIGHT_G)),
  WEIGHT_RULE,
  "weight",
);

const PARAM_SPECS = {
  includeSublocations: [
    "include_sublocations",
    paramSpec(
      v.pipe(
        optionalPicklist(SublocationsSchema).schema,
        v.transform((value) => value !== "0"),
      ),
      EMPTY_STOCK_FILTERS.includeSublocations,
      oneOf(SublocationsSchema),
    ),
  ],
  itemKind: ["item_kind", optionalPicklist(StockItemKindSchema)],
  kitState: ["kit_state", optionalPicklist(KitReadinessKindSchema)],
  listingId: ["listing_id", PositiveIdSpec],
  locationId: ["location_id", PositiveIdSpec],
  maxWeightG: ["max_weight_g", WeightSpec],
  measured: ["measured", optionalPicklist(StockMeasuredFilterSchema)],
  minWeightG: ["min_weight_g", WeightSpec],
  q: ["q", paramSpec(SingleTextParamSchema, "", "")],
  statuses: [
    "status",
    paramSpec(StatusesParamSchema, [], oneOf(StockItemStatusSchema)),
  ],
  trackingMode: ["tracking_mode", optionalPicklist(TrackingModeSchema)],
} as const satisfies Record<
  keyof Omit<StockItemFilterState, "attributes">,
  readonly [string, ParamSpec<unknown>]
>;

const readParam = <Value>(
  params: URLSearchParams,
  param: string,
  spec: ParamSpec<Value>,
): { readonly error: StockFilterError | null; readonly value: Value } => {
  const result = v.safeParse(spec.schema, params.getAll(param), {
    abortPipeEarly: true,
  });
  if (result.success) return { error: null, value: result.output };
  const repeated = result.issues[0].type === "max_length";
  return {
    error: filterError(
      repeated ? "repeated" : spec.code,
      param,
      repeated ? "must appear once" : spec.rule,
    ),
    value: spec.fallback,
  };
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
        filterError(
          "attributes_off",
          "attribute",
          "filters need attributes turned on",
        ),
      ],
      value: new Map(),
    };
  }
  const read = [...new Set(entries.map(([key]) => key))].map((key) => {
    const attributeId = parseOrNull(CanonicalAttributeKeySchema, key);
    if (attributeId === null) {
      return {
        error: filterError("choice", key, "must name an attribute by its id"),
        pair: null,
      };
    }
    const { error, value } = readParam(params, key, PositiveIdSpec);
    return {
      error,
      pair: value === null ? null : ([attributeId, value] as const),
    };
  });
  return {
    errors: compact(read.map((entry) => entry.error)),
    value: new Map(compact(read.map((entry) => entry.pair))),
  };
};

type ParsedFilterValues = {
  readonly [Key in keyof typeof PARAM_SPECS]: v.InferOutput<
    (typeof PARAM_SPECS)[Key][1]["schema"]
  >;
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
  const parsed = mapValues(
    PARAM_SPECS,
    ([param, spec]: readonly [string, ParamSpec<unknown>]) =>
      readParam(params, param, spec),
  );
  const values = mapValues(
    parsed,
    (entry) => entry.value,
  ) as ParsedFilterValues;
  const rangeError =
    values.minWeightG !== null &&
    values.maxWeightG !== null &&
    values.minWeightG > values.maxWeightG
      ? filterError(
          "range",
          "min_weight_g",
          "cannot be greater than max_weight_g",
        )
      : null;
  return {
    errors: [
      ...compact(Object.values(parsed).map((entry) => entry.error)),
      ...attributes.errors,
      ...(rangeError === null ? [] : [rangeError]),
    ],
    filters: { ...values, attributes: attributes.value },
  };
};
