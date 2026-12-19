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
import { assembleItemKit, itemKitReads } from "#db/stock/accessories.ts";
import { itemActiveAllocationRowsQuery } from "#db/stock/allocations/guards.ts";
import {
  checkedOutMapOf,
  SCANNER_ITEM_COLUMNS,
} from "#db/stock/allocations/on-hand.ts";
import {
  attributeOptionLinksQuery,
  optionIdsOf,
  stockHeld,
} from "#db/stock/attribute-snapshot.ts";
import { activeHoldRowsQuery } from "#db/stock/hold-reads.ts";
import type { StockItem } from "#db/stock/items.ts";
import { kitMembersOf } from "#db/stock/kit-members.ts";
import { withPathParts } from "#db/stock/locations.ts";
import { capacityReads } from "#db/stock/query.ts";
import { requiredMapValue, sumOf } from "#fp";
import { requireValue } from "#shared/required-value.ts";
import { checkedOutQuantityOf } from "#shared/stock/allocations/rules.ts";
import {
  type LocationCapacity,
  locationCapacities,
  projectOnHandItems,
} from "#shared/stock/calculators.ts";
import { effectiveStockStatus } from "#shared/stock/holds.ts";
import {
  allowedItemEventsWithAllocations,
  itemAllocationHold,
} from "#shared/stock/items.ts";
import type { KitRollup } from "#shared/stock/kit-rollup.ts";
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
import { todayDateInTz } from "#shared/timezone.ts";

type StockLocationRow = DecodedRowOf<"stock_locations">;

const itemRecords = recordsOf(tables.stock_items);

/** Detailed inspect payload for one stock item. */
type InspectedStockItem = {
  readonly accessories: readonly InspectedAccessory[];
  readonly allocatedQuantity: number;
  readonly allowedEvents: readonly StockItemEvent[];
  readonly attributes: readonly InspectedAttribute[];
  readonly checkedOutQuantity: number;
  readonly item: StockItem & { readonly attributeOptionIds: number[] };
  readonly kind: "stock_item";
  readonly kitRollup: KitRollup;
  readonly location: Pick<StockLocationRow, "id" | "name" | "path" | "status">;
  readonly heldQuantity: number;
};

/** Detailed inspect payload for one stock location. */
type InspectedStockLocation = {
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

type InspectedWarehouseRecord = InspectedStockItem | InspectedStockLocation;

const NO_ATTRIBUTES: ListingAttributesById = new Map();

const allocatedQuantityOf = sumOf((row: { quantity: number }) => row.quantity);

const inspectStockItem = async (
  id: number,
): Promise<InspectedStockItem | null> => {
  const item = from(tables.stock_items).where({ id });
  const today = todayDateInTz(settingsRead.timezone);
  const [
    [stored],
    [location],
    kitItems,
    links,
    kitLocations,
    checkedOut,
    kitHolds,
    activeAllocRows,
    holds,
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
    ...itemKitReads(id, false, today, false),
    itemActiveAllocationRowsQuery(id).pick("quantity", "status"),
    activeHoldRowsQuery(today, [id]),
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
  const { itemById, kitRollup } = assembleItemKit(
    id,
    kitItems,
    links,
    checkedOut,
    kitHolds,
  );
  const { accessories } = kitMembersOf(
    links,
    [...itemById.values()],
    kitLocations,
    id,
  );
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
      itemAllocationHold(activeAllocRows, holds),
    ),
    attributes: options.map((option) =>
      pick(option, ["attributeName", "optionText"]),
    ),
    checkedOutQuantity: checkedOutQuantityOf(activeAllocRows),
    heldQuantity: allocatedQuantityOf(holds),
    item: {
      ...stored,
      attributeOptionIds: options.map((option) => option.id),
      status: effectiveStockStatus(stored.status, holds.length > 0),
    },
    kind: "stock_item",
    kitRollup,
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
      .select((item) => ({
        ...pick(item, SCANNER_ITEM_COLUMNS),
        held: stockHeld("stock_item", item.id),
      })),
    attributeOptionLinksQuery("stock_location", id).pick("optionId"),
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
        new Set([id]),
        checkedOutByItem,
      ),
      id,
    ),
    expectedItems: projectOnHandItems(binItems, checkedOutByItem)
      .toSorted((a, b) => a.sku.localeCompare(b.sku))
      .map(({ held, ...item }) => ({
        ...item,
        locationPath: location.path,
        status: effectiveStockStatus(item.status, Boolean(held)),
      })),
    kind: "stock_location",
    location: {
      ...withPathParts(location),
      attributeOptionIds: optionIdsOf(optionRows),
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
