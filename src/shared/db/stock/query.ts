/**
 * Read-side stock queries for location capacity meters and declarative stock
 * item filtering (shared by the HTML pages and the JSON API).
 */

import { pick } from "@std/collections/pick";
import type { TxScope } from "#db/client.ts";
import {
  combinePageParts,
  pageRows,
  primaryPageRows,
  readPage,
  whenPart,
} from "#db/fill-together.ts";
import { readBatch, readBatchOn } from "#db/read.ts";
import { allIdsQuery } from "#db/record-table.ts";
import {
  among,
  and,
  atLeast,
  atMost,
  type Condition,
  equal,
  greaterThan,
  inQuery,
  notEqual,
  or,
} from "#db/select/expression.ts";
import { from, tableNode } from "#db/select/query.ts";
import type { Node, Query, Selection } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import type { RowsStatement } from "#db/sql.ts";
import {
  allKitLinksQuery,
  kitAccessoryStatusQuery,
  kitHoldsQuery,
  packedKitLinksQuery,
  STOCK_MEASURE_COLUMNS,
  STOCK_PHYSICAL_COLUMNS,
} from "#db/stock/accessories.ts";
import { activeHoldsQuery, liveHoldRows } from "#db/stock/hold-reads.ts";
import { listingChoicesQuery } from "#db/stock/item-choices.ts";
import { allItemListingLinksQuery } from "#db/stock/item-listings.ts";
import type {
  LinkOptionChoice,
  LocationPathRow,
} from "#db/stock/link-writes.ts";
import { onHandQuantity, outQuantity } from "#db/stock/on-hand.ts";
import {
  ATTRIBUTE_OPTION_LINKS,
  selectableAttributesPart,
  selectedAttributesPart,
} from "#features/attributes/db.ts";
import {
  type AttributeFilterGroup,
  facetedAttributeFilterGroups,
  filterByAttributes,
} from "#features/attributes/filter.ts";
import {
  compact,
  fieldById,
  groupToMap,
  identity,
  mapById,
  requiredMapValue,
} from "#fp";
import { idSet } from "#shared/fp-records.ts";
import type { HydratedRows } from "#shared/rest/crud-api-types.ts";
import {
  type LocationCapacity,
  locationCapacities,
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
  kitReadinessFor,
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

/** Keep a recorded empty batch, but omit one that is all out on loan. */
export const onHandStock = (item: Node<"stock_items">) =>
  and(
    among(item.status, STOCK_ITEM_ON_HAND_STATUSES),
    or(
      equal(item.quantity, 0),
      greaterThan(item.quantity, outQuantity(item.id)),
    ),
  );

const onHandMeasureItemsQuery = () =>
  from(tables.stock_items)
    .where(onHandStock)
    .select((item) => ({
      ...pick(item, STOCK_PHYSICAL_COLUMNS),
      quantity: onHandQuantity(item),
    }));

export const capacityItemReads = () =>
  [onHandMeasureItemsQuery(), packedKitLinksQuery()] as const;

export const capacitySnapshotOn = (tx: TxScope) =>
  readBatchOn(tx, [
    from(tables.stock_locations).pick(...LOCATION_CAPACITY_COLUMNS, "path"),
    ...capacityItemReads(),
  ]);

export const capacityReads = () =>
  [
    from(tables.stock_locations).pick(...LOCATION_CAPACITY_COLUMNS),
    ...capacityItemReads(),
  ] as const;

/** Read the tree and its contents in the same batch. */
export const getLocationCapacityMap = async (
  read: typeof readBatch,
  targetIds: ReadonlySet<number>,
): Promise<ReadonlyMap<number, LocationCapacity>> =>
  locationCapacities(...(await read(capacityReads())), targetIds);

export const locationCapacityDataPart = (primary = false) => {
  const [tree, contents, packed] = capacityReads();
  const part = primary ? primaryPageRows : pageRows;
  return combinePageParts(
    {
      items: part(contents),
      links: part(packed),
      locations: part(tree),
    },
    identity,
  );
};

export const locationCapacityExtras = (
  rows: readonly { readonly id: number }[],
  data: {
    readonly items: Parameters<typeof locationCapacities>[1];
    readonly links: Parameters<typeof locationCapacities>[2];
    readonly locations: Parameters<typeof locationCapacities>[0];
  },
): HydratedRows => {
  if (rows.length === 0) return new Map();
  const capacities = locationCapacities(
    data.locations,
    data.items,
    data.links,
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
    : inQuery(
        item.id,
        from(tables.stock_item_listings)
          .where({ listingId })
          .values((link) => link.stockItemId),
      );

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

const stockColumns =
  <Fields extends Selection>(select: (item: Node<"stock_items">) => Fields) =>
  (matching: MatchingStockItems, onHand: boolean) =>
    matching.select((item) => ({
      ...select(item),
      quantity: onHand ? onHandQuantity(item) : item.quantity,
    }));

/** Every column of an item. The API list sends the whole record. */
export const wholeStockItems = stockColumns((item) => item);

/** The columns that a list and its totals show. This read opens no scan
 *  token. */
export const listedStockItems = stockColumns((item) => ({
  ...pick(item, STOCK_MEASURE_COLUMNS),
  itemKind: item.itemKind,
}));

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
  readonly optionIdsByItem: ReadonlyMap<number, number[]>;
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
  Pick<FilteredStockItemsResult<never>, "listings" | "locations">
> => {
  const [locations, listings] = await readBatch([
    filterLocationsQuery(),
    listingChoicesQuery(),
  ]);
  return { listings, locations: locationChoices(locations) };
};

type StockReads<Item> = {
  readonly columns: (
    matching: MatchingStockItems,
    onHand: boolean,
  ) => RowsStatement<Item>;
  readonly includeKitReadiness: boolean;
  readonly includeListMeta?: boolean;
  readonly includeOptionIds?: boolean;
  readonly includeSummary?: boolean;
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
  const { attributeCatalog, attributesByItem } = await readPage({
    attributeCatalog: needListMeta
      ? selectableAttributesPart("stock_item")
      : pageRows<AttributeFilterGroup>(null),
    attributesByItem: selectedAttributesPart("stock_item", candidateIds),
  });
  return { attributeCatalog, attributesByItem };
};

/** Load and filter stock items using SQL pushdown plus pure predicates, and
 *  return the filtered rows together with their calculated summary. */
export const queryFilteredStockItems = async <Item extends FilterableStockItem>(
  filters: StockItemFilterState,
  options: StockReads<Item>,
): Promise<FilteredStockItemsResult<Item>> => {
  const needListMeta = options.includeListMeta ?? true;
  const needSummary = options.includeSummary ?? true;
  const needLinks = needListMeta || options.includeKitReadiness || needSummary;
  const needAccessories = needListMeta || options.includeKitReadiness;
  const today = todayDateInTz(settingsRead.timezone);
  const { ids, items: matchingItems } = matchingStockItems(filters, today);
  const {
    holds,
    kitAccessories,
    kitLinks,
    listingLinks,
    listings,
    locations,
    optionIdsByItem,
    sqlItems,
  } = await readPage({
    holds: pageRows(
      options.includeKitReadiness && ids !== undefined
        ? kitHoldsQuery(today, ids)
        : activeHoldsQuery(today, ids),
    ),
    kitAccessories: whenPart(
      needAccessories,
      () => pageRows(kitAccessoryStatusQuery()),
      [],
    ),
    kitLinks: whenPart(needLinks, () => pageRows(allKitLinksQuery()), []),
    listingLinks: whenPart(
      needListMeta,
      () => pageRows(allItemListingLinksQuery()),
      [],
    ),
    listings: whenPart(needListMeta, () => pageRows(listingChoicesQuery()), []),
    locations: pageRows(filterLocationsQuery()),
    optionIdsByItem: whenPart(
      options.includeOptionIds ?? false,
      () =>
        ATTRIBUTE_OPTION_LINKS.stock_item.idsByKeyPart(
          ids ?? allIdsQuery(tables.stock_items),
        ),
      new Map<number, number[]>(),
    ),
    sqlItems: pageRows(
      options.columns(matchingItems, filters.quantity === "on_hand"),
    ),
  });

  const locationIds = locationFilterSet(
    locations,
    filters.locationId,
    filters.includeSublocations,
  );
  const held = heldQuantityByItem(holds);
  const kitReadinessByItem = options.includeKitReadiness
    ? kitReadinessFor(
        mapById(withKitHolds(held))(kitAccessories),
        kitLinks,
        settingsRead.warehouseReservedReady,
      )(sqlItems)
    : new Map<number, KitReadinessKind>();

  const candidates = applyStockItemFilters(sqlItems, filters, {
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
    optionIdsByItem,
    summary: summarizeStockCollection(items, kitLinks),
  };
};
