// effects: pure
/** Declarative stock item filters: the filter state, its links, and the pure
 *  in-memory filter. `filter-parse.ts` reads the state from a query string. */

import * as v from "valibot";
import {
  attributeFilterParams,
  type SelectedAttributeFilters,
} from "#features/attributes/filter.ts";
import { identity } from "#fp";
import { filterParams, type ParamWriter } from "#shared/filter-href.ts";
import type { StockMeasureItem } from "#shared/stock/calculators.ts";
import {
  type KitReadinessKind,
  KitReadinessKindSchema,
  showStockAvailability,
} from "#shared/stock/kit-rollup.ts";
import {
  isStockItemOnHand,
  type StockItemStatus,
} from "#shared/stock/machines.ts";
import {
  type StockItemKind,
  StockItemKindSchema,
  type TrackingMode,
  TrackingModeSchema,
} from "#shared/stock/primitives.ts";

export const StockMeasuredFilterSchema = v.picklist([
  "complete",
  "missing_weight",
  "missing_dims",
]);
export type StockMeasuredFilter = v.InferOutput<
  typeof StockMeasuredFilterSchema
>;

export const StockQuantityFilterSchema = v.picklist(["on_hand"]);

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
  readonly quantity: v.InferOutput<typeof StockQuantityFilterSchema> | null;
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
  quantity: null,
  statuses: [],
  trackingMode: null,
};

/** The state key, URL parameter, label prefix and choices of each filter. */
export const STOCK_PICKLIST_FILTERS = [
  ["quantity", "quantity", "stock.metrics", StockQuantityFilterSchema],
  ["itemKind", "item_kind", "stock.item_kind", StockItemKindSchema],
  ["trackingMode", "tracking_mode", "stock.tracking_mode", TrackingModeSchema],
  ["kitState", "kit_state", "stock.kit.state", KitReadinessKindSchema],
  [
    "measured",
    "measured",
    "stock.filter.measured_option",
    StockMeasuredFilterSchema,
  ],
] as const;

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
  ...STOCK_PICKLIST_FILTERS.map(([key, param]) =>
    fieldWriter(param, key, identity),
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
  readonly heldIds: Pick<ReadonlySet<number>, "has" | "size">;
  readonly kitReadinessByItem: ReadonlyMap<number, KitReadinessKind>;
  readonly listingItemIds: ReadonlySet<number> | null;
  readonly locationIds: ReadonlySet<number> | null;
};

type MeasuredFields = Pick<
  StockMeasureItem,
  "heightMm" | "lengthMm" | "weightG" | "widthMm"
>;

const hasAllDims = (item: MeasuredFields): boolean =>
  item.lengthMm !== null && item.widthMm !== null && item.heightMm !== null;

const MEASURED_CHECKS: Readonly<
  Record<StockMeasuredFilter, (item: MeasuredFields) => boolean>
> = {
  complete: (item) => item.weightG !== null && hasAllDims(item),
  missing_dims: (item) => !hasAllDims(item),
  missing_weight: (item) => item.weightG === null,
};

const matchesWeightRange = (
  weightG: number | null,
  minWeightG: number | null,
  maxWeightG: number | null,
): boolean => {
  if (minWeightG === null && maxWeightG === null) return true;
  if (weightG === null) return false;
  return (
    (minWeightG === null || weightG >= minWeightG) &&
    (maxWeightG === null || weightG <= maxWeightG)
  );
};

const matchesQuery = (
  item: Pick<StockMeasureItem, "name" | "sku">,
  needle: string,
): boolean => {
  if (needle === "") return true;
  return (
    item.sku.toLowerCase().includes(needle) ||
    item.name.toLowerCase().includes(needle)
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
  const needle = filters.q.toLowerCase();
  const statusSet =
    filters.statuses.length === 0 ? null : new Set(filters.statuses);
  const shown =
    context.heldIds.size === 0
      ? items
      : items.map(showStockAvailability(context.heldIds));
  return shown.filter(
    (item) =>
      (context.locationIds === null ||
        context.locationIds.has(item.locationId)) &&
      (context.listingItemIds === null ||
        context.listingItemIds.has(item.id)) &&
      (statusSet === null ||
        statusSet.has(item.status) ||
        (statusSet.has("reserved") && context.heldIds.has(item.id))) &&
      (filters.quantity === null || isStockItemOnHand(item)) &&
      (filters.itemKind === null || item.itemKind === filters.itemKind) &&
      (filters.trackingMode === null ||
        item.trackingMode === filters.trackingMode) &&
      (filters.kitState === null ||
        context.kitReadinessByItem.get(item.id) === filters.kitState) &&
      (filters.measured === null || MEASURED_CHECKS[filters.measured](item)) &&
      matchesWeightRange(
        item.weightG,
        filters.minWeightG,
        filters.maxWeightG,
      ) &&
      matchesQuery(item, needle),
  );
};
