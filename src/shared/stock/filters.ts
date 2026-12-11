// effects: pure
/** Declarative stock item filters: the filter state, its links, and the pure
 *  in-memory filter. `filter-parse.ts` reads the state from a query string. */

import * as v from "valibot";
import {
  attributeFilterParams,
  type SelectedAttributeFilters,
} from "#shared/attribute-filter.ts";
import { filterParams, type ParamWriter } from "#shared/filter-href.ts";
import type { StockMeasureItem } from "#shared/stock/calculators.ts";
import type { KitReadinessKind } from "#shared/stock/kit-rollup.ts";
import type { StockItemStatus } from "#shared/stock/machines.ts";
import type { StockItemKind, TrackingMode } from "#shared/stock/primitives.ts";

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

const stockFilterEntries = (
  state: StockItemFilterState,
): [string, string][] => [
  ...filterParams(STOCK_FILTER_WRITERS, state),
  ...attributeFilterParams(state.attributes),
];

/** Build a URL carrying all non-default stock filters, including attributes. */
export const stockFilterHref = (
  basePath: string,
  state: StockItemFilterState,
): string => {
  const query = new URLSearchParams(stockFilterEntries(state)).toString();
  return query === "" ? basePath : `${basePath}?${query}`;
};

/** Whether any stock filter is currently active. */
export const hasActiveStockFilters = (state: StockItemFilterState): boolean =>
  stockFilterEntries(state).length > 0;

/** One filterable stock item with its item kind. */
export type FilterableStockItem = StockMeasureItem & {
  readonly itemKind: StockItemKind;
};

/** Context needed to apply pure stock filters over loaded items. */
type StockFilterContext = {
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

/** Apply every stock item filter but the attribute choices in one pure pass.
 *  The attribute bars offer the options of the rows that this pass keeps, so
 *  the caller applies the attribute choices after it. */
export const applyStockItemFilters = <Item extends FilterableStockItem>(
  items: readonly Item[],
  filters: StockItemFilterState,
  context: StockFilterContext,
): Item[] => {
  const statusSet =
    filters.statuses.length === 0 ? null : new Set(filters.statuses);
  return items.filter(
    (item) =>
      matchesScopeAndTaxonomy(item, filters, context, statusSet) &&
      matchesKitAndMeasures(item, filters, context),
  );
};
