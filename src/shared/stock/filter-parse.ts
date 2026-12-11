// effects: pure
/** Reads the stock item filters from a query string and names each fault. */

import * as v from "valibot";
import { compact, mapNotNullish, uniqueBy } from "#fp";
import {
  attributeFilterParam,
  type SelectedAttributeFilters,
} from "#shared/attribute-filter.ts";
import {
  type StockItemFilterState,
  StockMeasuredFilterSchema,
} from "#shared/stock/filters.ts";
import { KitReadinessKindSchema } from "#shared/stock/kit-rollup.ts";
import {
  type StockItemStatus,
  StockItemStatusSchema,
} from "#shared/stock/machines.ts";
import {
  MAX_WEIGHT_G,
  StockItemKindSchema,
  TrackingModeSchema,
} from "#shared/stock/primitives.ts";
import {
  parseNonNegativeInt,
  parsePositiveInt,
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

type ParseFieldResult<Value> = {
  readonly error: StockFilterError | null;
  readonly value: Value;
};

const parsedOk = <Value>(value: Value): ParseFieldResult<Value> => ({
  error: null,
  value,
});

const filterError = (
  code: StockFilterErrorCode,
  param: string,
  rule: string,
): StockFilterError => ({ code, message: `${param} ${rule}`, param });

const POSITIVE_ID_RULE = "must be a positive whole number";

type StringPicklist = v.PicklistSchema<readonly string[], undefined>;

const oneOf = (schema: StringPicklist): string =>
  `must be one of: ${schema.options.join(", ")}`;

/** A reader of one optional parameter with one parse rule. A blank value
 *  means that the filter is off. */
const optionalReader =
  <Value>(
    parse: (raw: string) => Value | null,
    code: StockFilterErrorCode,
    rule: string,
  ) =>
  (params: URLSearchParams, name: string): ParseFieldResult<Value | null> => {
    const raw = params.get(name)?.trim() ?? "";
    if (raw === "") return parsedOk(null);
    const parsed = parse(raw);
    return parsed === null
      ? { error: filterError(code, name, rule), value: null }
      : parsedOk(parsed);
  };

const readOptionalPositiveId = optionalReader(
  parsePositiveInt,
  "choice",
  POSITIVE_ID_RULE,
);

const parseWeightValue = (raw: string): number | null => {
  const weight = parseNonNegativeInt(raw);
  return weight === null || weight > MAX_WEIGHT_G ? null : weight;
};

const readOptionalWeight = optionalReader(
  parseWeightValue,
  "weight",
  `must be a whole number from 0 to ${MAX_WEIGHT_G}`,
);

const readOptionalPicklist = <Schema extends StringPicklist>(
  params: URLSearchParams,
  name: string,
  schema: Schema,
): ParseFieldResult<v.InferOutput<Schema> | null> =>
  optionalReader(
    (raw): v.InferOutput<Schema> | null => parseOrNull(schema, raw),
    "choice",
    oneOf(schema),
  )(params, name);

const SublocationsSchema = v.picklist(["0", "1"]);

const readIncludeSublocations = (
  params: URLSearchParams,
): ParseFieldResult<boolean> => {
  const { error, value } = readOptionalPicklist(
    params,
    "include_sublocations",
    SublocationsSchema,
  );
  return { error, value: value !== "0" };
};

const readStatuses = (
  params: URLSearchParams,
): ParseFieldResult<readonly StockItemStatus[]> => {
  const tokens = params
    .getAll("status")
    .flatMap((entry) => entry.split(","))
    .map((token) => token.trim())
    .filter((token) => token !== "");
  const valid = new Set(
    compact(tokens.map((token) => parseOrNull(StockItemStatusSchema, token))),
  );
  const statuses = StockItemStatusSchema.options.filter((status) =>
    valid.has(status),
  );
  return valid.size === new Set(tokens).size
    ? parsedOk(statuses)
    : {
        error: filterError("choice", "status", oneOf(StockItemStatusSchema)),
        value: [],
      };
};

const ATTRIBUTE_PREFIX = "attribute_";

/** Parse an `attribute_<id>` key strictly in canonical decimal form so keys
 *  like `attribute_01` cannot alias `attribute_1`. */
const parseCanonicalAttributeKey = (key: string): number | null => {
  const id = parsePositiveInt(key.slice(ATTRIBUTE_PREFIX.length));
  return id !== null && attributeFilterParam(id) === key ? id : null;
};

type AttributeEntry = {
  readonly error: StockFilterError | null;
  readonly pair: readonly [number, number] | null;
};

const readAttributeEntry = ([key, rawValue]: [
  string,
  string,
]): AttributeEntry => {
  const attributeId = parseCanonicalAttributeKey(key);
  if (attributeId === null) {
    return {
      error: filterError("choice", key, "must name an attribute by its id"),
      pair: null,
    };
  }
  const trimmed = rawValue.trim();
  if (trimmed === "") return { error: null, pair: null };
  const optionId = parsePositiveInt(trimmed);
  return optionId === null
    ? { error: filterError("choice", key, POSITIVE_ID_RULE), pair: null }
    : { error: null, pair: [attributeId, optionId] };
};

const readAttributeFilters = (
  params: URLSearchParams,
  attributesEnabled: boolean,
): {
  readonly blockedByFeature: boolean;
  readonly errors: readonly StockFilterError[];
  readonly value: SelectedAttributeFilters;
} => {
  const entries = [...params.entries()].filter(([key]) =>
    key.startsWith(ATTRIBUTE_PREFIX),
  );
  const hasValue = entries.some(([, value]) => value.trim() !== "");
  if (hasValue && !attributesEnabled) {
    return {
      blockedByFeature: true,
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
  const read = entries.map(readAttributeEntry);
  return {
    blockedByFeature: false,
    errors: compact(read.map((entry) => entry.error)),
    value: new Map(compact(read.map((entry) => entry.pair))),
  };
};

/** The parameters that hold one value each. `status` can repeat. */
const SINGLE_VALUE_PARAMS = [
  "include_sublocations",
  "item_kind",
  "kit_state",
  "listing_id",
  "location_id",
  "max_weight_g",
  "measured",
  "min_weight_g",
  "q",
  "tracking_mode",
];

/** A parameter that holds one value has no rule to pick between two. */
const repeatedErrors = (
  params: URLSearchParams,
  skipAttributes: boolean,
): StockFilterError[] => {
  const names = [...new Set(params.keys())].filter(
    (name) =>
      SINGLE_VALUE_PARAMS.includes(name) ||
      (!skipAttributes && name.startsWith(ATTRIBUTE_PREFIX)),
  );
  return mapNotNullish((name: string) =>
    params.getAll(name).length > 1
      ? filterError("repeated", name, "must appear once")
      : null,
  )(names);
};

const rangeErrorOrNull = (
  minWeightG: number | null,
  maxWeightG: number | null,
): StockFilterError | null =>
  minWeightG !== null && maxWeightG !== null && minWeightG > maxWeightG
    ? filterError(
        "range",
        "min_weight_g",
        "cannot be greater than max_weight_g",
      )
    : null;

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
  const parsed = {
    includeSublocations: readIncludeSublocations(params),
    itemKind: readOptionalPicklist(params, "item_kind", StockItemKindSchema),
    kitState: readOptionalPicklist(params, "kit_state", KitReadinessKindSchema),
    listingId: readOptionalPositiveId(params, "listing_id"),
    locationId: readOptionalPositiveId(params, "location_id"),
    maxWeightG: readOptionalWeight(params, "max_weight_g"),
    measured: readOptionalPicklist(
      params,
      "measured",
      StockMeasuredFilterSchema,
    ),
    minWeightG: readOptionalWeight(params, "min_weight_g"),
    statuses: readStatuses(params),
    trackingMode: readOptionalPicklist(
      params,
      "tracking_mode",
      TrackingModeSchema,
    ),
  };
  // Each value keeps the type of its own reader.
  const values = Object.fromEntries(
    Object.entries(parsed).map(([key, entry]) => [key, entry.value]),
  ) as { readonly [Key in keyof typeof parsed]: (typeof parsed)[Key]["value"] };
  return {
    errors: uniqueBy((error: StockFilterError) => error.param)([
      ...repeatedErrors(params, attributes.blockedByFeature),
      ...attributes.errors,
      ...compact([
        ...Object.values(parsed).map((entry) => entry.error),
        rangeErrorOrNull(values.minWeightG, values.maxWeightG),
      ]),
    ]),
    filters: {
      ...values,
      attributes: attributes.value,
      q: (params.get("q") ?? "").trim(),
    },
  };
};
