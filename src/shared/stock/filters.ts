// effects: pure
/** Declarative stock item filters: one specification for URL query parsing,
 *  JSON API validation, pure in-memory filtering, and filter-bar links. */

import * as v from "valibot";
import type { AttributeWithOptions } from "#db/attributes.ts";
import { unique } from "#fp";
import {
  attributeFilterParams,
  filterByAttributes,
  type SelectedAttributeFilters,
} from "#shared/attribute-filter.ts";
import { filterParams, type ParamWriter } from "#shared/filter-href.ts";
import type { StockMeasureItem } from "#shared/stock/calculators.ts";
import {
  type KitReadinessKind,
  KitReadinessKindSchema,
} from "#shared/stock/kit-rollup.ts";
import {
  type StockItemStatus,
  StockItemStatusSchema,
} from "#shared/stock/machines.ts";
import {
  MAX_WEIGHT_G,
  type StockItemKind,
  StockItemKindSchema,
  type TrackingMode,
  TrackingModeSchema,
} from "#shared/stock/primitives.ts";
import {
  parseNonNegativeInt,
  parsePositiveInt,
} from "#shared/validation/number.ts";
import { parseOrNull } from "#shared/validation/parse.ts";

export const StockMeasuredFilterSchema = v.picklist([
  "complete",
  "missing_weight",
  "missing_dims",
]);
export type StockMeasuredFilter = v.InferOutput<
  typeof StockMeasuredFilterSchema
>;

/** Parsed stock item filter choices. */
export type StockItemFilterState = {
  readonly attributes: SelectedAttributeFilters;
  readonly includeSublocations: boolean;
  readonly itemKind: StockItemKind | null;
  readonly kitState: KitReadinessKind | null;
  readonly listingId: number | null;
  readonly locationId: number | null;
  readonly maxWeightG: number | null;
  readonly measured: StockMeasuredFilter | null;
  readonly minWeightG: number | null;
  readonly q: string;
  readonly statuses: readonly StockItemStatus[];
  readonly trackingMode: TrackingMode | null;
};

export const EMPTY_STOCK_FILTERS: StockItemFilterState = {
  attributes: new Map(),
  includeSublocations: true,
  itemKind: null,
  kitState: null,
  listingId: null,
  locationId: null,
  maxWeightG: null,
  measured: null,
  minWeightG: null,
  q: "",
  statuses: [],
  trackingMode: null,
};

/** One listing choice shown in the stock filter bar. */
export type StockFilterListingOption = {
  readonly id: number;
  readonly name: string;
};

/** One location choice shown in the stock filter bar. */
export type StockFilterLocationOption = {
  readonly id: number;
  readonly path: string;
};

type ParseFieldResult<Value> = {
  readonly error: string | null;
  readonly value: Value;
};

const parsedOk = <Value>(value: Value): ParseFieldResult<Value> => ({
  error: null,
  value,
});

const parsedError = <Value>(
  value: Value,
  error: string,
): ParseFieldResult<Value> => ({ error, value });

const readOptionalValue = <Value>(
  params: URLSearchParams,
  name: string,
  parse: (raw: string) => Value | null,
  message: string,
): ParseFieldResult<Value | null> => {
  const raw = params.get(name)?.trim() ?? "";
  if (raw === "") return parsedOk(null);
  const parsed = parse(raw);
  return parsed === null ? parsedError(null, message) : parsedOk(parsed);
};

const optionalIntReader =
  (
    parse: (raw: string) => number | null,
    messageFor: (name: string) => string,
  ) =>
  (params: URLSearchParams, name: string): ParseFieldResult<number | null> =>
    readOptionalValue(params, name, parse, messageFor(name));

const readOptionalPositiveId = optionalIntReader(
  parsePositiveInt,
  (name) => `${name} must be a positive whole number`,
);

const parseWeightValue = (raw: string): number | null => {
  const weight = parseNonNegativeInt(raw);
  return weight === null || weight > MAX_WEIGHT_G ? null : weight;
};

const readOptionalWeight = optionalIntReader(
  parseWeightValue,
  (name) => `${name} must be a whole number from 0 to ${MAX_WEIGHT_G}`,
);

const readOptionalPicklist = <Schema extends v.GenericSchema>(
  params: URLSearchParams,
  name: string,
  schema: Schema,
  message: string,
): ParseFieldResult<v.InferOutput<Schema> | null> =>
  readOptionalValue(params, name, (raw) => parseOrNull(schema, raw), message);

const readIncludeSublocations = (
  params: URLSearchParams,
): ParseFieldResult<boolean> => {
  const raw = params.get("include_sublocations")?.trim() ?? "";
  if (raw === "" || raw === "1" || raw === "true") return parsedOk(true);
  if (raw === "0" || raw === "false") return parsedOk(false);
  return parsedError(true, "include_sublocations must be 0 or 1");
};

const readStatuses = (
  params: URLSearchParams,
): ParseFieldResult<readonly StockItemStatus[]> => {
  const tokens = params
    .getAll("status")
    .flatMap((entry) => entry.split(","))
    .map((token) => token.trim())
    .filter((token) => token !== "");
  if (tokens.length === 0) return parsedOk([]);
  const parsed = tokens.map((token) =>
    parseOrNull(StockItemStatusSchema, token),
  );
  if (parsed.some((value) => value === null)) {
    return parsedError([], "status must name valid stock item statuses");
  }
  const valid = new Set(parsed as StockItemStatus[]);
  return parsedOk(
    StockItemStatusSchema.options.filter((status) => valid.has(status)),
  );
};

const ATTRIBUTE_KEY_PATTERN = /^attribute_(\d+)$/;

const readAttributeFilters = (
  params: URLSearchParams,
  attributesEnabled: boolean,
): ParseFieldResult<SelectedAttributeFilters> => {
  const entries = [...params.entries()].filter(
    ([key, value]) => ATTRIBUTE_KEY_PATTERN.test(key) && value.trim() !== "",
  );
  if (entries.length === 0) return parsedOk(new Map());
  if (!attributesEnabled) {
    return parsedError(
      new Map(),
      "attribute filters need attributes turned on",
    );
  }
  const parsedEntries: [number, number][] = [];
  for (const [key, rawValue] of entries) {
    const attributeId = parsePositiveInt(key.slice("attribute_".length));
    const optionId = parsePositiveInt(rawValue);
    if (attributeId === null || optionId === null) {
      return parsedError(new Map(), `${key} must be a positive whole number`);
    }
    // single-assignment-ignore: build validated attribute filter pairs
    parsedEntries.push([attributeId, optionId]);
  }
  return parsedOk(new Map(parsedEntries));
};

/** Parse all declared stock filter query parameters. Returns both the parsed
 *  filter state and any validation errors so JSON API routes can return 400. */
export const parseStockItemFilters = (
  params: URLSearchParams,
  options: { readonly attributesEnabled: boolean },
): {
  readonly errors: readonly string[];
  readonly filters: StockItemFilterState;
} => {
  const parsed = {
    attributes: readAttributeFilters(params, options.attributesEnabled),
    includeSublocations: readIncludeSublocations(params),
    itemKind: readOptionalPicklist(
      params,
      "item_kind",
      StockItemKindSchema,
      "item_kind must be primary or accessory",
    ),
    kitState: readOptionalPicklist(
      params,
      "kit_state",
      KitReadinessKindSchema,
      "kit_state must be complete, incomplete, or no_accessories",
    ),
    listingId: readOptionalPositiveId(params, "listing_id"),
    locationId: readOptionalPositiveId(params, "location_id"),
    maxWeightG: readOptionalWeight(params, "max_weight_g"),
    measured: readOptionalPicklist(
      params,
      "measured",
      StockMeasuredFilterSchema,
      "measured must be complete, missing_weight, or missing_dims",
    ),
    minWeightG: readOptionalWeight(params, "min_weight_g"),
    statuses: readStatuses(params),
    trackingMode: readOptionalPicklist(
      params,
      "tracking_mode",
      TrackingModeSchema,
      "tracking_mode must be unit or bulk",
    ),
  };
  const rangeError =
    parsed.minWeightG.value !== null &&
    parsed.maxWeightG.value !== null &&
    parsed.minWeightG.value > parsed.maxWeightG.value
      ? "min_weight_g cannot be greater than max_weight_g"
      : null;
  const fieldErrors = [
    ...Object.values(parsed).map((entry) => entry.error),
    rangeError,
  ].filter((error): error is string => error !== null);
  const values = Object.fromEntries(
    Object.entries(parsed).map(([key, entry]) => [key, entry.value]),
  ) as { readonly [K in keyof typeof parsed]: (typeof parsed)[K]["value"] };
  return {
    errors: unique(fieldErrors),
    filters: { ...values, q: (params.get("q") ?? "").trim() },
  };
};

const optStr = (value: number | null): string | null =>
  value === null ? null : String(value);

const fieldWriter = <Key extends keyof StockItemFilterState>(
  name: string,
  key: Key,
  format: (value: StockItemFilterState[Key]) => string | null,
): ParamWriter<StockItemFilterState> => ({
  name,
  value: (state) => format(state[key]),
});

const STRING_FILTER_PAIRS: readonly (readonly [
  string,
  "itemKind" | "kitState" | "measured" | "trackingMode",
])[] = [
  ["item_kind", "itemKind"],
  ["tracking_mode", "trackingMode"],
  ["kit_state", "kitState"],
  ["measured", "measured"],
];

const STOCK_FILTER_WRITERS: readonly ParamWriter<StockItemFilterState>[] = [
  fieldWriter("location_id", "locationId", optStr),
  {
    name: "include_sublocations",
    value: (state) =>
      state.locationId !== null && !state.includeSublocations ? "0" : null,
  },
  fieldWriter("listing_id", "listingId", optStr),
  fieldWriter("status", "statuses", (statuses) =>
    statuses.length === 0 ? null : statuses.join(","),
  ),
  ...STRING_FILTER_PAIRS.map(([name, key]) =>
    fieldWriter(name, key, (value) => value),
  ),
  fieldWriter("min_weight_g", "minWeightG", optStr),
  fieldWriter("max_weight_g", "maxWeightG", optStr),
  fieldWriter("q", "q", (q) => (q === "" ? null : q)),
];

/** Build a URL carrying all non-default stock filters, including attributes. */
export const stockFilterHref = (
  basePath: string,
  state: StockItemFilterState,
): string => {
  const entries: [string, string][] = [
    ...filterParams(STOCK_FILTER_WRITERS, state),
    ...attributeFilterParams(state.attributes),
  ];
  const query = new URLSearchParams(entries).toString();
  return query === "" ? basePath : `${basePath}?${query}`;
};

/** Whether any stock filter is currently active. */
export const hasActiveStockFilters = (state: StockItemFilterState): boolean =>
  state.locationId !== null ||
  state.listingId !== null ||
  state.statuses.length > 0 ||
  state.itemKind !== null ||
  state.trackingMode !== null ||
  state.kitState !== null ||
  state.measured !== null ||
  state.minWeightG !== null ||
  state.maxWeightG !== null ||
  state.q !== "" ||
  state.attributes.size > 0;

/** One filterable stock item with its item kind. */
export type FilterableStockItem = StockMeasureItem & {
  readonly itemKind: StockItemKind;
};

/** Context needed to apply pure stock filters over loaded items. */
export type StockFilterContext = {
  readonly attributesByItem: ReadonlyMap<number, AttributeWithOptions[]>;
  readonly kitReadinessByItem: ReadonlyMap<number, KitReadinessKind>;
  readonly listingItemIds: ReadonlySet<number> | null;
  readonly locationIds: ReadonlySet<number> | null;
};

const matchesMeasured = (
  item: Pick<StockMeasureItem, "heightMm" | "lengthMm" | "weightG" | "widthMm">,
  measured: StockMeasuredFilter | null,
): boolean => {
  if (measured === null) return true;
  const hasDims =
    item.lengthMm !== null && item.widthMm !== null && item.heightMm !== null;
  if (measured === "complete") return item.weightG !== null && hasDims;
  if (measured === "missing_weight") return item.weightG === null;
  return !hasDims;
};

const matchesWeightRange = (
  weightG: number | null,
  minWeightG: number | null,
  maxWeightG: number | null,
): boolean => {
  if (minWeightG === null && maxWeightG === null) return true;
  if (weightG === null) return false;
  if (minWeightG !== null && weightG < minWeightG) return false;
  return maxWeightG === null || weightG <= maxWeightG;
};

const matchesQuery = (
  item: Pick<StockMeasureItem, "name" | "sku">,
  query: string,
): boolean => {
  if (query === "") return true;
  const needle = query.toLowerCase();
  return (
    item.sku.toLowerCase().includes(needle) ||
    item.name.toLowerCase().includes(needle)
  );
};

const matchesScopeAndTaxonomy = (
  item: FilterableStockItem,
  filters: StockItemFilterState,
  context: StockFilterContext,
  statusSet: ReadonlySet<StockItemStatus> | null,
): boolean => {
  if (
    context.locationIds !== null &&
    !context.locationIds.has(item.locationId)
  ) {
    return false;
  }
  if (context.listingItemIds !== null && !context.listingItemIds.has(item.id)) {
    return false;
  }
  if (statusSet !== null && !statusSet.has(item.status)) return false;
  if (filters.itemKind !== null && item.itemKind !== filters.itemKind) {
    return false;
  }
  return (
    filters.trackingMode === null || item.trackingMode === filters.trackingMode
  );
};

const matchesKitAndMeasures = (
  item: FilterableStockItem,
  filters: StockItemFilterState,
  context: StockFilterContext,
): boolean => {
  if (
    filters.kitState !== null &&
    context.kitReadinessByItem.get(item.id) !== filters.kitState
  ) {
    return false;
  }
  return (
    matchesMeasured(item, filters.measured) &&
    matchesWeightRange(item.weightG, filters.minWeightG, filters.maxWeightG) &&
    matchesQuery(item, filters.q)
  );
};

/** Apply all declared stock item filters in one pure pass. */
export const applyStockItemFilters = <Item extends FilterableStockItem>(
  items: readonly Item[],
  filters: StockItemFilterState,
  context: StockFilterContext,
): Item[] => {
  const statusSet =
    filters.statuses.length === 0 ? null : new Set(filters.statuses);
  const matched = items.filter(
    (item) =>
      matchesScopeAndTaxonomy(item, filters, context, statusSet) &&
      matchesKitAndMeasures(item, filters, context),
  );
  return filterByAttributes(
    filters.attributes,
    context.attributesByItem,
  )(matched);
};
