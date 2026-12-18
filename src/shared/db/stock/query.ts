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
import type { RowsStatement } from "#db/sql.ts";
import {
  packedKitLinksQuery,
  STOCK_MEASURE_COLUMNS,
  STOCK_PHYSICAL_COLUMNS,
} from "#db/stock/accessories.ts";
import {
  checkedOutMapOf,
  checkedOutQuantitiesQuery,
} from "#db/stock/allocations/on-hand.ts";
import { allKitLinksQuery } from "#db/stock/forecast/catalog-reads.ts";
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
import type { HydratedRows } from "#shared/rest/crud-api-types.ts";
import {
  type LocationCapacity,
  locationCapacities,
  projectOnHandItems,
  type StockCollectionSummary,
  type StockKitLink,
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
  type KitReadinessKind,
  type KitStatusItem,
  kitReadinessKindOf,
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
    "path",
  );

const onHandMeasureItemsQuery = () =>
  from(tables.stock_items)
    .where((item) => among(item.status, STOCK_ITEM_ON_HAND_STATUSES))
    .pick(...STOCK_PHYSICAL_COLUMNS);

/** The three non-location reads that `locationCapacities` takes: items on hand,
 *  packed kit links, and physically checked-out quantities. */
export const capacityItemReads = () =>
  [
    onHandMeasureItemsQuery(),
    packedKitLinksQuery(),
    checkedOutQuantitiesQuery(),
  ] as const;

/** The four reads that `locationCapacities` takes: the locations, the items
 *  on hand, the packed kit links, and physically checked-out quantities. */
export const capacityReads = () =>
  [locationCapacityQuery(), ...capacityItemReads()] as const;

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
      checkedOutMapOf(checkedOut),
      targetIds,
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
  (primary: boolean) =>
  async (rows: readonly { readonly id: number }[]): Promise<HydratedRows> => {
    if (rows.length === 0) return new Map();
    const capacities = await getLocationCapacityMap(
      primary ? readBatchPrimary : readBatch,
      new Set(rows.map(({ id }) => id)),
    );
    return new Map(
      [...capacities].map(([id, cap]) => [
        id,
        { capacity: wireLocationCapacity(cap) },
      ]),
    );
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

/** The stock items that the SQL part of the filters keeps, with no columns
 *  chosen yet. */
const matchingStockItems = (filters: StockItemFilterState) =>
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
              itemListingLinks.linkedParentIds(filters.listingId),
            )
          : null,
      ]),
    )
    .sortedBy("id");

type MatchingStockItems = ReturnType<typeof matchingStockItems>;

/** Every column of an item. The API list sends the whole record. */
export const wholeStockItems = (matching: MatchingStockItems) =>
  matching.everyColumn();

/** The columns that a list and its totals show. This read opens no scan
 *  token. */
export const listedStockItems = (matching: MatchingStockItems) =>
  matching.pick(...STOCK_MEASURE_COLUMNS, "itemKind");

const kitAccessoryStatusItemsQuery = () =>
  from(tables.stock_items)
    .where((item) =>
      inQuery(
        item.id,
        from(tables.stock_item_accessories).values(
          (link) => link.accessoryItemId,
        ),
      ),
    )
    .pick("id", "quantity", "status", "trackingMode");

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

type FilteredStockItemsResult<Item> = {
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

const EMPTY_FILTER_META = {
  kitAccessories: [] as KitStatusItem[],
  kitLinks: [] as StockKitLink[],
  listingLinks: [] as {
    readonly listingId: number;
    readonly stockItemId: number;
  }[],
  listings: [] as LinkOptionChoice[],
};

const loadFilterInputs = async <Item>(
  itemQuery: RowsStatement<Item>,
  options: {
    readonly includeKitReadiness: boolean;
    readonly needKits: boolean;
    readonly onHand: boolean;
    readonly needListMeta: boolean;
  },
) => {
  const base = [itemQuery, locationTreeQuery()] as const;
  if (options.needListMeta || options.includeKitReadiness) {
    const choices = options.needListMeta
      ? ([
          listingChoicesQuery(),
          from(tables.stock_item_listings)
            .sortedBy("listingId")
            .pick("listingId", "stockItemId"),
        ] as const)
      : ([] as const);
    const [
      sqlItems,
      locations,
      kitLinks,
      kitAccessories,
      checkedOut,
      listings = EMPTY_FILTER_META.listings,
      listingLinks = EMPTY_FILTER_META.listingLinks,
    ] = await readBatch([
      ...base,
      allKitLinksQuery(),
      kitAccessoryStatusItemsQuery(),
      checkedOutQuantitiesQuery(),
      ...choices,
    ]);
    return {
      checkedOut,
      kitAccessories,
      kitLinks,
      listingLinks,
      listings,
      locations,
      sqlItems,
    };
  }
  const reads = options.onHand
    ? ([...base, checkedOutQuantitiesQuery()] as const)
    : base;
  const [kitLinks, sqlItems, locations, checkedOut = []] = options.needKits
    ? await readBatch([packedKitLinksQuery(), ...reads])
    : ([EMPTY_FILTER_META.kitLinks, ...(await readBatch(reads))] as const);
  return {
    ...EMPTY_FILTER_META,
    checkedOut,
    kitLinks,
    locations,
    sqlItems,
  };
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
  options: {
    readonly columns: (matching: MatchingStockItems) => RowsStatement<Item>;
    readonly includeKitReadiness: boolean;
    readonly includeListMeta?: boolean;
    readonly includeSummary?: boolean;
  },
): Promise<FilteredStockItemsResult<Item>> => {
  const needListMeta = options.includeListMeta ?? true;
  const needKits =
    options.includeKitReadiness || (options.includeSummary ?? true);
  const {
    checkedOut,
    kitAccessories,
    kitLinks,
    listingLinks,
    listings,
    locations,
    sqlItems,
  } = await loadFilterInputs(options.columns(matchingStockItems(filters)), {
    includeKitReadiness: options.includeKitReadiness,
    needKits,
    needListMeta,
    onHand: filters.quantity === "on_hand",
  });

  const locationIds = locationFilterSet(
    locations,
    filters.locationId,
    filters.includeSublocations,
  );
  const outByItem = checkedOutMapOf(checkedOut);
  const kitReadinessByItem = options.includeKitReadiness
    ? (() => {
        const readinessOf = kitReadinessKindOf({
          checkedOutByItem: outByItem,
          itemsById: byId<KitStatusItem>([...kitAccessories, ...sqlItems]),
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
    kitReadinessByItem,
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

  const listingNameById = fieldById("name")(listings);
  const listingNamesByItem = groupToMap(
    (link: (typeof listingLinks)[number]) => link.stockItemId,
    (link) => requiredMapValue(listingNameById, link.listingId),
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
