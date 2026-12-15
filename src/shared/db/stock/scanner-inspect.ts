/**
 * Warehouse scanner inspect reads for stock items and stock locations. The
 * location read also supplies the expected on-hand items of a bin audit.
 */

import { pick } from "@std/collections/pick";
import {
  getSelectedAttributesForTargets,
  type ListingAttributesById,
} from "#db/attributes.ts";
import { readBatch } from "#db/read.ts";
import { recordsOf } from "#db/record-table.ts";
import { among, and, equal, inQuery } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { itemKitReads, kitMembersOf } from "#db/stock/accessories.ts";
import { itemActiveAllocationRowsQuery } from "#db/stock/allocation-guards.ts";
import type { StockItem } from "#db/stock/items.ts";
import { checkedOutMapOf, SCANNER_ITEM_COLUMNS } from "#db/stock/on-hand.ts";
import { capacityReads } from "#db/stock/query.ts";
import { byId, requiredMapValue, sumOf } from "#fp";
import { requireValue } from "#shared/required-value.ts";
import { checkedOutQuantityOf } from "#shared/stock/allocations.ts";
import {
  type LocationCapacity,
  locationCapacities,
  projectOnHandItems,
} from "#shared/stock/calculators.ts";
import { codeOf, parentPathOf } from "#shared/stock/hierarchy.ts";
import {
  allowedItemEventsWithAllocations,
  itemAllocationHold,
} from "#shared/stock/items.ts";
import { type KitRollup, kitRollupFor } from "#shared/stock/kit-rollup.ts";
import {
  STOCK_ITEM_ON_HAND_STATUSES,
  STOCK_LOCATION_MACHINE,
  type StockItemEvent,
  type StockLocationEvent,
} from "#shared/stock/machines.ts";
import type { StockTargetKind } from "#shared/stock/targets.ts";
import type {
  AuditItemSummary,
  InspectedAccessory,
  InspectedAttribute,
} from "#shared/stock/wire.ts";

type StockLocationRow = DecodedRowOf<"stock_locations">;

const itemRecords = recordsOf(tables.stock_items);

/**
 * Detailed inspect payload for one stock item.
 *
 * @unread-fields external-output: serialized into inspect JSON by
 *   api-stock-scanner.ts
 */
export type InspectedStockItem = {
  readonly accessories: readonly InspectedAccessory[];
  readonly allocatedQuantity: number;
  readonly allowedEvents: readonly StockItemEvent[];
  readonly attributes: readonly InspectedAttribute[];
  readonly checkedOutQuantity: number;
  readonly item: StockItem & { readonly attributeOptionIds: number[] };
  readonly kind: "stock_item";
  readonly kitRollup: KitRollup;
  readonly location: Pick<StockLocationRow, "id" | "name" | "path" | "status">;
};

/**
 * Detailed inspect payload for one stock location.
 *
 * @unread-fields external-output: serialized into inspect JSON by
 *   api-stock-scanner.ts
 */
export type InspectedStockLocation = {
  readonly allowedEvents: readonly StockLocationEvent[];
  readonly capacity: LocationCapacity;
  readonly expectedItems: readonly AuditItemSummary[];
  readonly kind: "stock_location";
  readonly location: StockLocationRow & {
    readonly attributeOptionIds: number[];
    readonly code: string;
    readonly parentPath: string;
  };
};

export type InspectedWarehouseRecord =
  | InspectedStockItem
  | InspectedStockLocation;

const NO_ATTRIBUTES: ListingAttributesById = new Map();

const allocatedQuantityOf = sumOf((row: { quantity: number }) => row.quantity);

const inspectStockItem = async (
  id: number,
): Promise<InspectedStockItem | null> => {
  const item = from(tables.stock_items).where({ id });
  const [
    [stored],
    [location],
    kitItems,
    links,
    kitLocations,
    checkedOut,
    activeAllocRows,
  ] = await readBatch([
    itemRecords.byId(id).everyColumn(),
    from(tables.stock_locations)
      .where((loc) =>
        inQuery(
          loc.id,
          item.values((row) => row.locationId),
        ),
      )
      .pick("id", "name", "path", "status"),
    ...itemKitReads(id, false),
    itemActiveAllocationRowsQuery(id).pick("quantity", "status"),
  ]);
  if (stored === undefined) return null;
  const selectedByItem = settingsRead.features.attributes
    ? await getSelectedAttributesForTargets("stock_item", [id])
    : NO_ATTRIBUTES;
  const options = (selectedByItem.get(id) ?? []).flatMap((group) =>
    group.options.map((option) => ({
      attributeName: group.name,
      id: option.id,
      optionText: option.text,
    })),
  );
  const { accessories } = kitMembersOf(links, kitItems, kitLocations, id);
  return {
    accessories: accessories.map((acc) =>
      pick(acc, [
        "accessoryItemId",
        "locationPath",
        "name",
        "packedInsideParent",
        "quantityRequired",
        "requiredInKit",
        "sku",
        "status",
      ]),
    ),
    allocatedQuantity: allocatedQuantityOf(activeAllocRows),
    allowedEvents: allowedItemEventsWithAllocations(
      stored.status,
      itemAllocationHold(activeAllocRows),
    ),
    attributes: options.map((option) =>
      pick(option, ["attributeName", "optionText"]),
    ),
    checkedOutQuantity: checkedOutQuantityOf(activeAllocRows),
    item: { ...stored, attributeOptionIds: options.map((option) => option.id) },
    kind: "stock_item",
    kitRollup: kitRollupFor(
      id,
      byId(kitItems),
      links,
      settingsRead.warehouseReservedReady,
      checkedOutMapOf(checkedOut),
    ),
    location: requireValue(location, "Stock item has no location"),
  };
};

const inspectStockLocation = async (
  id: number,
): Promise<InspectedStockLocation | null> => {
  const [
    locationRows,
    binItems,
    optionRows,
    locations,
    measureItems,
    packedLinks,
    checkedOutRows,
  ] = await readBatch([
    recordsOf(tables.stock_locations).byId(id).everyColumn(),
    from(tables.stock_items)
      .where((item) =>
        and(
          equal(item.locationId, id),
          among(item.status, STOCK_ITEM_ON_HAND_STATUSES),
        ),
      )
      .pick(...SCANNER_ITEM_COLUMNS),
    from(tables.attribute_option_links)
      .where((link) =>
        and(equal(link.entityType, "stock_location"), equal(link.entityId, id)),
      )
      .sortedBy("optionId")
      .pick("optionId"),
    ...capacityReads(),
  ]);
  const location = locationRows[0];
  if (location === undefined) return null;
  const checkedOutByItem = checkedOutMapOf(checkedOutRows);
  return {
    allowedEvents: STOCK_LOCATION_MACHINE.eventsFrom(location.status),
    capacity: requiredMapValue(
      locationCapacities(
        locations,
        measureItems,
        packedLinks,
        checkedOutByItem,
      ),
      id,
    ),
    expectedItems: projectOnHandItems(binItems, checkedOutByItem)
      .toSorted((a, b) => a.sku.localeCompare(b.sku))
      .map((item) => ({ ...item, locationPath: location.path })),
    kind: "stock_location",
    location: {
      ...location,
      attributeOptionIds: optionRows.map((row) => row.optionId),
      code: codeOf(location.path),
      parentPath: parentPathOf(location.path),
    },
  };
};

/** The detail of one warehouse item or location, or null when no row holds
 *  the id. */
export const inspectWarehouseRecord = (
  kind: StockTargetKind,
  id: number,
): Promise<InspectedWarehouseRecord | null> =>
  kind === "stock_item" ? inspectStockItem(id) : inspectStockLocation(id);
