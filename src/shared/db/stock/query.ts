/**
 * Read-side stock queries for location capacity meters and declarative stock
 * item filtering (shared by the HTML pages and the JSON API).
 */

import {
  getSelectedAttributesForTargets,
  selectableAttributes,
} from "#db/attributes.ts";
import { readBatch, readBatchPrimary } from "#db/read.ts";
import {
  among,
  and,
  atLeast,
  atMost,
  type Condition,
  equal,
  inQuery,
  notEqual,
  or,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  allKitLinksQuery,
  packedKitLinksQuery,
  STOCK_MEASURE_COLUMNS,
} from "#db/stock/accessories.ts";
import { allItemListingLinksQuery } from "#db/stock/item-listings.ts";
import { listingChoicesQuery, type StockItem } from "#db/stock/items.ts";
import type {
  LinkOptionChoice,
  LocationPathRow,
} from "#db/stock/link-writes.ts";
import { byId, compact, mapById, requiredMapValue } from "#fp";
import {
  type AttributeFilterGroup,
  facetedAttributeFilterGroups,
  filterByAttributes,
} from "#shared/attribute-filter.ts";
import type { HydratedRows } from "#shared/rest/crud-api-types.ts";
import {
  type LocationCapacity,
  locationCapacities,
  type StockCollectionSummary,
  type StockMeasureItem,
  summarizeStockCollection,
} from "#shared/stock/calculators.ts";
import { parseStockItemFilters } from "#shared/stock/filter-parse.ts";
import {
  applyStockItemFilters,
  type StockItemFilterState,
} from "#shared/stock/filters.ts";
import { inTreeOrder, locationSubtreeIds } from "#shared/stock/hierarchy.ts";
import {
  type KitReadinessKind,
  kitRollupFor,
} from "#shared/stock/kit-rollup.ts";
import { STOCK_ITEM_ON_HAND_STATUSES } from "#shared/stock/machines.ts";
import { wireLocationCapacity } from "#shared/stock/wire.ts";

/** Parse stock item filter query params using the site's current Attributes flag. */
export const parseStockRequestFilters = (request: Request) =>
  parseStockItemFilters(new URL(request.url).searchParams, {
    attributesEnabled: settingsRead.features.attributes,
  });

const locationCapacityQuery = () =>
  from(tables.stock_locations).pick(
    "id",
    "innerHeightMm",
    "innerLengthMm",
    "innerWidthMm",
    "maxVolumeCm3",
    "maxWeightG",
    "parentId",
  );

const onHandMeasureItemsQuery = () =>
  from(tables.stock_items)
    .where((item) => among(item.status, STOCK_ITEM_ON_HAND_STATUSES))
    .pick(...STOCK_MEASURE_COLUMNS);

/** Compute live subtree capacities for all warehouse locations in one batch. */
export const getLocationCapacityMap = async (
  primary = false,
): Promise<ReadonlyMap<number, LocationCapacity>> => {
  const reader = primary ? readBatchPrimary : readBatch;
  const [locations, items, packedLinks] = await reader([
    locationCapacityQuery(),
    onHandMeasureItemsQuery(),
    packedKitLinksQuery(),
  ]);
  return locationCapacities(locations, items, packedLinks);
};

/** Hydrate snake_case `capacity` onto stock location JSON API rows. */
export const hydrateLocationCapacity =
  (primary = false) =>
  async (rows: readonly { readonly id: number }[]): Promise<HydratedRows> => {
    if (rows.length === 0) return new Map();
    const capacities = await getLocationCapacityMap(primary);
    return mapById((row: { readonly id: number }) => ({
      capacity: wireLocationCapacity(requiredMapValue(capacities, row.id)),
    }))(rows);
  };

const measuredSqlConditions = (
  item: Node<"stock_items">,
  measured: StockItemFilterState["measured"],
): Condition | null => {
  if (measured === "complete") {
    return and(
      notEqual(item.weightG, null),
      notEqual(item.lengthMm, null),
      notEqual(item.widthMm, null),
      notEqual(item.heightMm, null),
    );
  }
  if (measured === "missing_weight") return equal(item.weightG, null);
  if (measured === "missing_dims") {
    return or(
      equal(item.lengthMm, null),
      equal(item.widthMm, null),
      equal(item.heightMm, null),
    );
  }
  return null;
};

const filteredStockItemsQuery = (filters: StockItemFilterState) =>
  from(tables.stock_items)
    .where((item) =>
      compact<Condition>([
        filters.statuses.length > 0
          ? among(item.status, filters.statuses)
          : null,
        filters.itemKind !== null
          ? equal(item.itemKind, filters.itemKind)
          : null,
        filters.trackingMode !== null
          ? equal(item.trackingMode, filters.trackingMode)
          : null,
        filters.minWeightG !== null
          ? atLeast(item.weightG, filters.minWeightG)
          : null,
        filters.maxWeightG !== null
          ? atMost(item.weightG, filters.maxWeightG)
          : null,
        measuredSqlConditions(item, filters.measured),
        filters.listingId !== null
          ? inQuery(
              item.id,
              from(tables.stock_item_listings)
                .where({ listingId: filters.listingId })
                .values((link) => link.stockItemId),
            )
          : null,
      ]),
    )
    .sortedBy("id")
    .everyColumn();

const kitAccessoryMeasureItemsQuery = () =>
  from(tables.stock_items)
    .where((item) =>
      inQuery(
        item.id,
        from(tables.stock_item_accessories).values(
          (link) => link.accessoryItemId,
        ),
      ),
    )
    .pick(...STOCK_MEASURE_COLUMNS);

const locationFilterSet = (
  locations: readonly {
    readonly id: number;
    readonly parentId: number | null;
  }[],
  locationId: number | null,
  includeSublocations: boolean,
): ReadonlySet<number> | null => {
  if (locationId === null) return null;
  if (includeSublocations) return locationSubtreeIds(locations, locationId);
  return locations.some((loc) => loc.id === locationId)
    ? new Set([locationId])
    : new Set();
};

export type FilteredStockItemsResult = {
  readonly attributeCatalog: readonly AttributeFilterGroup[];
  readonly attributeFilters: AttributeFilterGroup[];
  readonly items: StockItem[];
  readonly kitReadinessByItem: ReadonlyMap<number, KitReadinessKind>;
  readonly listingNamesByItem: ReadonlyMap<number, readonly string[]>;
  readonly listings: readonly LinkOptionChoice[];
  readonly locationPathById: ReadonlyMap<number, string>;
  readonly locations: readonly LocationPathRow[];
  readonly summary: StockCollectionSummary;
};

const filterLocationsQuery = () =>
  from(tables.stock_locations).pick("id", "parentId", "path");

const locationChoices = (
  locations: readonly LocationPathRow[],
): LocationPathRow[] =>
  inTreeOrder(locations).map(({ id, path }) => ({ id, path }));

/** The choices of the filter form, for a page that refuses its filters and
 *  so reads no stock. */
export const getStockFilterChoices = async (): Promise<
  Pick<FilteredStockItemsResult, "listings" | "locations">
> => {
  const [locations, listings] = await readBatch([
    filterLocationsQuery(),
    listingChoicesQuery(),
  ]);
  return { listings, locations: locationChoices(locations) };
};

/** Load and filter stock items using SQL pushdown plus pure predicates, and
 *  return the filtered rows together with their calculated summary. */
export const queryFilteredStockItems = async (
  filters: StockItemFilterState,
  options: { readonly includeKitReadiness: boolean },
): Promise<FilteredStockItemsResult> => {
  const [
    sqlItems,
    locations,
    listings,
    listingLinks,
    kitLinks,
    kitAccessories,
  ] = await readBatch([
    filteredStockItemsQuery(filters),
    filterLocationsQuery(),
    listingChoicesQuery(),
    allItemListingLinksQuery(),
    allKitLinksQuery(),
    options.includeKitReadiness
      ? kitAccessoryMeasureItemsQuery()
      : from(tables.stock_items)
          .where((item) => equal(item.id, -1))
          .pick(...STOCK_MEASURE_COLUMNS),
  ]);

  const locationIds = locationFilterSet(
    locations,
    filters.locationId,
    filters.includeSublocations,
  );
  const listingItemIds =
    filters.listingId === null
      ? null
      : new Set(
          listingLinks
            .filter((link) => link.listingId === filters.listingId)
            .map((link) => link.stockItemId),
        );

  const kitReadinessByItem = new Map<number, KitReadinessKind>();
  if (options.includeKitReadiness) {
    const itemsById = byId<StockMeasureItem>([...kitAccessories, ...sqlItems]);
    const reservedReady = settingsRead.warehouseReservedReady;
    for (const item of sqlItems) {
      // single-assignment-ignore: build readiness lookup map once per request
      kitReadinessByItem.set(
        item.id,
        kitRollupFor(item.id, itemsById, kitLinks, reservedReady).readiness
          .kind,
      );
    }
  }

  const candidates = applyStockItemFilters(sqlItems, filters, {
    kitReadinessByItem,
    listingItemIds,
    locationIds,
  });
  const candidateIds = candidates.map((item) => item.id);
  const [attributesByItem, attributeCatalog] = settingsRead.features.attributes
    ? await Promise.all([
        getSelectedAttributesForTargets("stock_item", candidateIds),
        filters.attributes.size > 0
          ? selectableAttributes("stock_item")()
          : Promise.resolve<AttributeFilterGroup[]>([]),
      ])
    : [new Map(), []];
  // Each attribute bar offers options that lead to a row under every other
  // active filter, while keeping any selected attribute clearable.
  const attributeFilters = facetedAttributeFilterGroups(
    candidateIds,
    filters.attributes,
    attributesByItem,
    attributeCatalog,
  );
  const items = filterByAttributes(
    filters.attributes,
    attributesByItem,
  )(candidates);

  const linksByItem = Map.groupBy(listingLinks, (link) => link.stockItemId);
  const listingNamesByItem = new Map(
    Array.from(linksByItem, ([itemId, links]) => [
      itemId,
      links.map((link) => link.listingName),
    ]),
  );

  return {
    attributeCatalog,
    attributeFilters,
    items,
    kitReadinessByItem,
    listingNamesByItem,
    listings,
    locationPathById: new Map(
      locations.map((loc) => [loc.id, loc.path] as const),
    ),
    locations: locationChoices(locations),
    summary: summarizeStockCollection(items, kitLinks),
  };
};
