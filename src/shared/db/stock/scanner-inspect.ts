/**
 * Single-batch warehouse scanner inspect reads for stock items and stock
 * locations (also supplies expected on-hand items for bin audit).
 */

import { pick } from "@std/collections";
import { getSelectedAttributesForTargets } from "#db/attributes.ts";
import { readBatch } from "#db/read.ts";
import { recordsOf } from "#db/record-table.ts";
import { among, and, equal } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  allKitLinksQuery,
  kitItemChoicesQuery,
  kitMembersOf,
  packedKitLinksQuery,
} from "#db/stock/accessories.ts";
import type { StockItem } from "#db/stock/items.ts";
import {
  locationCapacityQuery,
  onHandMeasureItemsQuery,
} from "#db/stock/query.ts";
import { byId, requiredMapValue } from "#fp";
import {
  type LocationCapacity,
  locationCapacities,
} from "#shared/stock/calculators.ts";
import { codeOf, parentPathOf } from "#shared/stock/hierarchy.ts";
import { type KitRollup, kitRollupFor } from "#shared/stock/kit-rollup.ts";
import {
  STOCK_ITEM_MACHINE,
  STOCK_ITEM_ON_HAND_STATUSES,
  STOCK_LOCATION_MACHINE,
  type StockItemEvent,
  type StockLocationEvent,
} from "#shared/stock/machines.ts";
import type { AuditItemSummary } from "#shared/stock/scanner.ts";
import type { StockTargetKind } from "#shared/stock/targets.ts";

type StockLocationRow = DecodedRowOf<"stock_locations">;

const itemRecords = recordsOf(tables.stock_items);

/**
 * Detailed inspect payload for one stock item (used by `/admin/stock/scanner`).
 *
 * @unread-fields external-output: serialized into inspect response JSON by
 *   api-stock-scanner.ts
 */
export type InspectedStockItem = {
  readonly accessories: readonly {
    readonly accessoryItemId: number;
    readonly locationPath: string;
    readonly name: string;
    readonly packedInsideParent: boolean;
    readonly quantityRequired: number;
    readonly requiredInKit: boolean;
    readonly sku: string;
    readonly status: StockItem["status"];
  }[];
  readonly allowedEvents: readonly StockItemEvent[];
  readonly attributes: readonly {
    readonly attributeName: string;
    readonly optionText: string;
  }[];
  readonly item: StockItem & { readonly attributeOptionIds: number[] };
  readonly kind: "stock_item";
  readonly kitRollup: KitRollup;
  readonly location: Pick<StockLocationRow, "id" | "name" | "path" | "status">;
};

/**
 * Detailed inspect payload for one stock location (also supplies audit expected items).
 *
 * @unread-fields external-output: serialized into inspect response JSON by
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

const inspectStockItem = async (
  id: number,
): Promise<InspectedStockItem | null> => {
  const [itemRows, locations, links, kitItems] = await readBatch([
    itemRecords.byId(id).everyColumn(),
    from(tables.stock_locations).pick("id", "name", "path", "status"),
    allKitLinksQuery(),
    kitItemChoicesQuery(),
  ]);
  const stored = itemRows[0];
  if (stored === undefined) return null;
  const location = requiredMapValue(byId(locations), stored.locationId);
  const selectedByItem = settingsRead.features.attributes
    ? await getSelectedAttributesForTargets("stock_item", [id])
    : new Map();
  const attributeGroups = selectedByItem.get(id) ?? [];
  const attributes = attributeGroups.flatMap(
    (group: { name: string; options: readonly { text: string }[] }) =>
      group.options.map((opt) => ({
        attributeName: group.name,
        optionText: opt.text,
      })),
  );
  const attributeOptionIds = attributeGroups.flatMap(
    (group: { options: readonly { id: number }[] }) =>
      group.options.map((opt) => opt.id),
  );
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
    allowedEvents: Object.keys(
      STOCK_ITEM_MACHINE.moves[stored.status],
    ) as StockItemEvent[],
    attributes,
    item: { ...stored, attributeOptionIds },
    kind: "stock_item",
    kitRollup: kitRollupFor(
      id,
      byId(kitItems),
      links,
      settingsRead.warehouseReservedReady,
    ),
    location,
  };
};

const inspectStockLocation = async (
  id: number,
): Promise<InspectedStockLocation | null> => {
  const [
    locationRows,
    capLocations,
    onHandItems,
    packedLinks,
    binItems,
    optionRows,
  ] = await readBatch([
    recordsOf(tables.stock_locations).byId(id).everyColumn(),
    locationCapacityQuery(),
    onHandMeasureItemsQuery(),
    packedKitLinksQuery(),
    from(tables.stock_items)
      .where((item) =>
        and(
          equal(item.locationId, id),
          among(item.status, STOCK_ITEM_ON_HAND_STATUSES),
        ),
      )
      .pick(
        "id",
        "locationId",
        "name",
        "quantity",
        "revision",
        "sku",
        "status",
      ),
    from(tables.attribute_option_links)
      .where((link) =>
        and(equal(link.entityType, "stock_location"), equal(link.entityId, id)),
      )
      .sortedBy("optionId")
      .pick("optionId"),
  ]);
  const location = locationRows[0];
  if (location === undefined) return null;
  const capacities = locationCapacities(capLocations, onHandItems, packedLinks);
  const expectedItems: AuditItemSummary[] = binItems
    .toSorted((a, b) => a.sku.localeCompare(b.sku))
    .map((item) => ({
      ...item,
      locationPath: location.path,
    }));
  return {
    allowedEvents: Object.keys(
      STOCK_LOCATION_MACHINE.moves[location.status],
    ) as StockLocationEvent[],
    capacity: requiredMapValue(capacities, id),
    expectedItems,
    kind: "stock_location",
    location: {
      ...location,
      attributeOptionIds: optionRows.map((row) => row.optionId),
      code: codeOf(location.path),
      parentPath: parentPathOf(location.path),
    },
  };
};

/** Single-batch detail read for one warehouse item or location. */
export const inspectWarehouseRecord = (
  kind: StockTargetKind,
  id: number,
): Promise<InspectedWarehouseRecord | null> =>
  kind === "stock_item" ? inspectStockItem(id) : inspectStockLocation(id);
