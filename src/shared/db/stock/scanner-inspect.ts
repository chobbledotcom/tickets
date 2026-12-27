/**
 * Warehouse scanner inspect reads for stock items and stock locations. The
 * location read also supplies the expected on-hand items of a bin audit.
 */

import { pick } from "@std/collections/pick";
import { readBatch } from "#db/read.ts";
import { recordsOf } from "#db/record-table.ts";
import { and, equal } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  allKitLinksQuery,
  kitHoldsQuery,
  kitItemChoicesQuery,
  kitMembersOf,
} from "#db/stock/accessories.ts";
import { liveHoldRows } from "#db/stock/hold-reads.ts";
import type { StockItem } from "#db/stock/items.ts";
import { onHandQuantity } from "#db/stock/on-hand.ts";
import { capacityReads, onHandStock } from "#db/stock/query.ts";
import { itemReservations } from "#db/stock/reservations.ts";
import {
  getSelectedAttributesForTargets,
  type ListingAttributesById,
} from "#features/attributes/db.ts";
import { byId, requiredMapValue } from "#fp";
import {
  type LocationCapacity,
  locationCapacities,
} from "#shared/stock/calculators.ts";
import { codeOf, parentPathOf } from "#shared/stock/hierarchy.ts";
import { effectiveStockStatus } from "#shared/stock/holds.ts";
import {
  type KitRollup,
  kitAvailability,
  kitRollupFor,
} from "#shared/stock/kit-rollup.ts";
import {
  allowedItemEvents,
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

/**
 * Detailed inspect payload for one stock item.
 *
 * @unread-fields external-output: serialized into inspect JSON by
 *   api-stock-scanner.ts
 */
export type InspectedStockItem = {
  readonly accessories: readonly InspectedAccessory[];
  readonly allowedEvents: readonly StockItemEvent[];
  readonly attributes: readonly InspectedAttribute[];
  readonly item: StockItem & { readonly attributeOptionIds: number[] };
  readonly kind: "stock_item";
  readonly kitRollup: KitRollup;
  readonly location: Pick<StockLocationRow, "id" | "name" | "path" | "status">;
  readonly onHandQuantity: number;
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

const inspectStockItem = async (
  id: number,
): Promise<InspectedStockItem | null> => {
  const [rows, locations, links, physicalItems, holds, reserved] =
    await readBatch([
      itemRecords.byId(id).everyColumn(),
      from(tables.stock_locations).pick("id", "name", "path", "status"),
      allKitLinksQuery(),
      kitItemChoicesQuery(),
      kitHoldsQuery(todayDateInTz(settingsRead.timezone), id),
      itemReservations(id).probe(),
    ]);
  const stored = rows[0];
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
  const kitItems = kitAvailability(physicalItems, holds);
  const items = byId(kitItems);
  const { heldQuantity, quantity, status } = requiredMapValue(items, id);
  const { accessories } = kitMembersOf(links, kitItems, locations, id);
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
    allowedEvents: allowedItemEvents(
      stored,
      quantity,
      heldQuantity !== undefined || reserved.length > 0,
    ),
    attributes: options.map((option) =>
      pick(option, ["attributeName", "optionText"]),
    ),
    item: {
      ...stored,
      attributeOptionIds: options.map((option) => option.id),
      status,
    },
    kind: "stock_item",
    kitRollup: kitRollupFor(
      id,
      items,
      links,
      settingsRead.warehouseReservedReady,
    ),
    location: requiredMapValue(byId(locations), stored.locationId),
    onHandQuantity: quantity,
  };
};

const inspectStockLocation = async (
  id: number,
): Promise<InspectedStockLocation | null> => {
  const holds = liveHoldRows(todayDateInTz(settingsRead.timezone));
  const [locationRows, binItems, optionRows, ...capacityRows] = await readBatch(
    [
      recordsOf(tables.stock_locations).byId(id).everyColumn(),
      from(tables.stock_items)
        .where((item) => and(equal(item.locationId, id), onHandStock(item)))
        .select((item) => ({
          held: holds.where({ stockItemId: item.id }).exists(),
          id: item.id,
          locationId: item.locationId,
          name: item.name,
          quantity: onHandQuantity(item),
          revision: item.revision,
          sku: item.sku,
          status: item.status,
          totalQuantity: item.quantity,
        })),
      from(tables.attribute_option_links)
        .where((link) =>
          and(
            equal(link.entityType, "stock_location"),
            equal(link.entityId, id),
          ),
        )
        .sortedBy("optionId")
        .pick("optionId"),
      ...capacityReads(),
    ],
  );
  const location = locationRows[0];
  if (location === undefined) return null;
  return {
    allowedEvents: STOCK_LOCATION_MACHINE.eventsFrom(location.status),
    capacity: requiredMapValue(
      locationCapacities(...capacityRows, new Set([id])),
      id,
    ),
    expectedItems: binItems
      .toSorted((a, b) => a.sku.localeCompare(b.sku))
      .map(({ held, ...item }) => ({
        ...item,
        locationPath: location.path,
        status: effectiveStockStatus(item.status, held),
      })),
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
