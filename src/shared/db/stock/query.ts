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
import { from, tableNode } from "#db/select/query.ts";
import type { Node, Query } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import type { RowsStatement } from "#db/sql.ts";
import {
  kitAccessoryStatusQuery,
  kitHoldsQuery,
  packedKitLinksQuery,
  STOCK_MEASURE_COLUMNS,
  STOCK_PHYSICAL_COLUMNS,
} from "#db/stock/accessories.ts";
import {
  checkedOutMapOf,
  checkedOutQuantitiesQuery,
} from "#db/stock/allocations/on-hand.ts";
import { allKitLinksQuery } from "#db/stock/forecast/catalog-reads.ts";
import { activeHoldsQuery, liveHoldRows } from "#db/stock/hold-reads.ts";
import { itemListingLinks } from "#db/stock/item-listings.ts";
import {
  type LinkOptionChoice,
  type LocationPathRow,
  locationTreeQuery,
} from "#db/stock/link-writes.ts";
import { listingChoicesQuery } from "#db/stock/listing-links.ts";
import {
  byId,
  compact,
  fieldById,
  groupToMap,
  mapById,
  requiredMapValue,
} from "#fp";
import {
  type AttributeFilterGroup,
  facetedAttributeFilterGroups,
  filterByAttributes,
} from "#shared/attribute-filter.ts";
import { idSet } from "#shared/fp-records.ts";
import type { HydratedRows } from "#shared/rest/crud-api-types.ts";
import {
  type LocationCapacity,
  locationCapacities,
  projectOnHandItems,
  type StockCollectionSummary,
  summarizeStockCollection,
} from "#shared/stock/calculators.ts";
import { parseStockItemFilters } from "#shared/stock/filter-parse.ts";
import {
  applyStockItemFilters,
  type FilterableStockItem,
  type StockItemFilterState,
} from "#shared/stock/filters.ts";
import { inTreeOrder, locationSubtreeIds } from "#shared/stock/hierarchy.ts";
import {
  heldQuantityByItem,
  type KitReadinessKind,
  type KitStatusItem,
  kitReadinessKindOf,
  withKitHolds,
} from "#shared/stock/kit-rollup.ts";
import { STOCK_ITEM_ON_HAND_STATUSES } from "#shared/stock/machines.ts";
import { wireLocationCapacity } from "#shared/stock/wire.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import type { DateString } from "#shared/validation/date-string.ts";

/** Parse stock item filter query params using the site's current Attributes flag. */
export const parseStockRequestFilters = (request: Request) =>
  parseStockItemFilters(new URL(request.url).searchParams, {
    attributesEnabled: settingsRead.features.attributes,
  });

export const LOCATION_CAPACITY_COLUMNS = [
  "id",
  "innerHeightMm",
  "innerLengthMm",
  "innerWidthMm",
  "maxVolumeCm3",
  "maxWeightG",
  "parentId",
] as const;

export const onHandStock = (item: Node<"stock_items">) =>
  among(item.status, STOCK_ITEM_ON_HAND_STATUSES);

const onHandMeasureItemsQuery = () =>
  from(tables.stock_items)
    .where(onHandStock)
    .pick(...STOCK_PHYSICAL_COLUMNS);

/** Items on hand, packed kit links, and checked-out quantities. */
export const capacityItemReads = () =>
  [
    onHandMeasureItemsQuery(),
    packedKitLinksQuery(),
    checkedOutQuantitiesQuery(),
  ] as const;

export const capacityReads = () =>
  [
    from(tables.stock_locations).pick(...LOCATION_CAPACITY_COLUMNS, "path"),
    ...capacityItemReads(),
  ] as const;

/** Compute live subtree capacities plus loaded locations in one batch. */
export const getLocationCapacitySnapshot = async (
  read: typeof readBatch = readBatch,
  targetIds?: ReadonlySet<number>,
) => {
  const [locations, items, links, checkedOut] = await read(capacityReads());
  return {
    capacities: locationCapacities(
      locations,
      items,
      links,
      targetIds,
      checkedOutMapOf(checkedOut),
    ),
    locations,
  };
};

/** Compute live subtree capacities for all (or `targetIds`) warehouse locations
 *  in one batch. `read` names where the batch runs: replica, primary, or tx. */
export const getLocationCapacityMap = async (
  read: typeof readBatch = readBatch,
  targetIds?: ReadonlySet<number>,
): Promise<ReadonlyMap<number, LocationCapacity>> =>
  (await getLocationCapacitySnapshot(read, targetIds)).capacities;

/** Hydrate snake_case `capacity` onto stock location JSON API rows. */
export const hydrateLocationCapacity =
  (primary = false) =>
  async (rows: readonly { readonly id: number }[]): Promise<HydratedRows> => {
    if (rows.length === 0) return new Map();
    const capacities = await getLocationCapacityMap(
      primary ? readBatchPrimary : readBatch,
      idSet(rows),
    );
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

const linkedToListing = (
  item: Node<"stock_items">,
  listingId: number | null,
) =>
  listingId === null
    ? null
    : inQuery(item.id, itemListingLinks.linkedParentIds(listingId));

/** Reserved includes a damaged or missing item that still has a hold. */
const statusMatches = (
  item: Node<"stock_items">,
  statuses: StockItemFilterState["statuses"],
  today: DateString,
) =>
  statuses.length === 0
    ? null
    : or(
        among(item.status, statuses),
        statuses.includes("reserved") &&
          liveHoldRows(today)
            .as("reservedHold")
            .where({ stockItemId: item.id })
            .exists(),
      );

const matchingStockItems = (
  filters: StockItemFilterState,
  today: DateString,
) => {
  const item = tableNode(tables.stock_items, tables.stock_items.singular);
  const conditions = compact<Condition>([
    filters.quantity === "on_hand" ? onHandStock(item) : null,
    statusMatches(item, filters.statuses, today),
    filters.itemKind !== null ? equal(item.itemKind, filters.itemKind) : null,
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
    linkedToListing(item, filters.listingId),
  ]);
  const rows = from(tables.stock_items).where(() => conditions);
  return {
    ids: conditions.length === 0 ? undefined : rows.values((row) => row.id),
    items: rows.sortedBy("id"),
  };
};

type MatchingStockItems = Query<Node<"stock_items">>;

/** Every column of an item. The API list sends the whole record. */
export const wholeStockItems = (matching: MatchingStockItems) =>
  matching.everyColumn();

/** The columns that a list and its totals show. This read opens no scan
 *  token. */
export const listedStockItems = (matching: MatchingStockItems) =>
  matching.pick(...STOCK_MEASURE_COLUMNS, "itemKind");

const locationFilterSet = (
  locations: readonly {
    readonly id: number;
    readonly parentId: number | null;
  }[],
  locationId: number | null,
  includeSublocations: boolean,
): ReadonlySet<number> | null => {
  if (locationId === null) return null;
  if (includeSublocations) return locationSubtreeIds(locations)(locationId);
  return locations.some((loc) => loc.id === locationId)
    ? new Set([locationId])
    : new Set();
};

export type FilteredStockItemsResult<Item> = {
  readonly attributeCatalog: readonly AttributeFilterGroup[];
  readonly attributeFilters: AttributeFilterGroup[];
  readonly items: Item[];
  readonly kitReadinessByItem: ReadonlyMap<number, KitReadinessKind>;
  readonly listingNamesByItem: ReadonlyMap<number, readonly string[]>;
  readonly listings: readonly LinkOptionChoice[];
  readonly locationPathById: ReadonlyMap<number, string>;
  readonly locations: readonly LocationPathRow[];
  readonly summary: StockCollectionSummary;
};

const locationChoices = (
  locations: readonly LocationPathRow[],
): LocationPathRow[] =>
  inTreeOrder(locations).map(({ id, path }) => ({ id, path }));

/** The choices of the filter form, for a page that refuses its filters and
 *  so reads no stock. */
export const getStockFilterChoices = async (): Promise<
  Pick<FilteredStockItemsResult<never>, "listings" | "locations">
> => {
  const [locations, listings] = await readBatch([
    locationTreeQuery(),
    listingChoicesQuery(),
  ]);
  return { listings, locations: locationChoices(locations) };
};

type StockReads<Item> = {
  readonly columns: (matching: MatchingStockItems) => RowsStatement<Item>;
  readonly includeKitReadiness: boolean;
  readonly includeListMeta?: boolean;
  readonly includeSummary?: boolean;
};

/** Labels and API requests can omit the tail. */
const filterReads = <Item>(
  filters: StockItemFilterState,
  {
    columns,
    includeListMeta = true,
    includeKitReadiness,
    includeSummary = true,
  }: StockReads<Item>,
) => {
  const today = todayDateInTz(settingsRead.timezone);
  const { ids, items } = matchingStockItems(filters, today);
  const holdsRead =
    includeKitReadiness && ids !== undefined
      ? kitHoldsQuery(today, ids)
      : activeHoldsQuery(today, ids);
  const base = [
    columns(items),
    locationTreeQuery(),
    holdsRead,
    checkedOutQuantitiesQuery(),
  ] as const;
  if (!includeListMeta && !includeKitReadiness && !includeSummary) {
    return base;
  }
  const links = [...base, allKitLinksQuery()] as const;
  if (!includeListMeta && !includeKitReadiness) return links;
  const parts = [...links, kitAccessoryStatusQuery()] as const;
  if (!includeListMeta) return parts;
  return [
    ...parts,
    listingChoicesQuery(),
    itemListingLinks.withNames(),
  ] as const;
};

const loadAttributeState = async (
  candidateIds: number[],
  filters: StockItemFilterState,
  needListMeta: boolean,
) => {
  if (
    !settingsRead.features.attributes ||
    (!needListMeta && filters.attributes.size === 0)
  ) {
    return {
      attributeCatalog: [] as AttributeFilterGroup[],
      attributesByItem: new Map(),
    };
  }
  const [attributesByItem, attributeCatalog] = await Promise.all([
    getSelectedAttributesForTargets("stock_item", candidateIds),
    needListMeta
      ? selectableAttributes("stock_item")()
      : Promise.resolve<AttributeFilterGroup[]>([]),
  ]);
  return { attributeCatalog, attributesByItem };
};

/** Load and filter stock items using SQL pushdown plus pure predicates, and
 *  return the filtered rows together with their calculated summary. */
export const queryFilteredStockItems = async <Item extends FilterableStockItem>(
  filters: StockItemFilterState,
  options: StockReads<Item>,
): Promise<FilteredStockItemsResult<Item>> => {
  const needListMeta = options.includeListMeta ?? true;
  const reads = filterReads(filters, options);
  const [
    sqlItems,
    locations,
    holds,
    checkedOut,
    kitLinks = [],
    kitAccessories = [],
    listings = [],
    listingLinks = [],
  ] = await readBatch(reads);

  const locationIds = locationFilterSet(
    locations,
    filters.locationId,
    filters.includeSublocations,
  );
  const outByItem = checkedOutMapOf(checkedOut);
  const held = heldQuantityByItem(holds);
  const kitReadinessByItem = options.includeKitReadiness
    ? (() => {
        const readinessOf = kitReadinessKindOf({
          checkedOutByItem: outByItem,
          itemsById: byId<KitStatusItem>(
            [...kitAccessories, ...sqlItems].map(withKitHolds(held)),
          ),
          links: kitLinks,
          reservedCountsAsReady: settingsRead.warehouseReservedReady,
        });
        return mapById((item: Item) => readinessOf(item.id))(sqlItems);
      })()
    : new Map<number, KitReadinessKind>();

  const visible =
    filters.quantity === "on_hand"
      ? projectOnHandItems(sqlItems, outByItem)
      : sqlItems;
  const candidates = applyStockItemFilters(visible, filters, {
    heldIds: held,
    kitReadinessByItem,
    listingItemIds: null,
    locationIds,
  });
  const candidateIds = candidates.map((item) => item.id);
  const { attributeCatalog, attributesByItem } = await loadAttributeState(
    candidateIds,
    filters,
    needListMeta,
  );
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

  const listingNamesByItem = groupToMap(
    (link: (typeof listingLinks)[number]) => link.stockItemId,
    (link) => link.listingName,
  )(listingLinks);

  return {
    attributeCatalog,
    attributeFilters,
    items,
    kitReadinessByItem,
    listingNamesByItem,
    listings,
    locationPathById: fieldById("path")(locations),
    locations: locationChoices(locations),
    summary: summarizeStockCollection(items, kitLinks),
  };
};
