/**
 * Warehouse scanner inspect reads for stock items and stock locations. The
 * location read also supplies the expected on-hand items of a bin audit.
 */

import { pick } from "@std/collections/pick";
import { selectedAttributeOptions } from "#db/attributes.ts";
import { readBatchPrimary } from "#db/read.ts";
import { recordsOf } from "#db/record-table.ts";
import { among, and, equal } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import type { RowsStatement } from "#db/sql.ts";
import {
  allKitLinksQuery,
  kitItemChoicesQuery,
  kitMembersOf,
} from "#db/stock/accessories.ts";
import type { StockItem } from "#db/stock/items.ts";
import { capacityReads } from "#db/stock/query.ts";
import { byId, requiredMapValue } from "#fp";
import { siteFeatures } from "#shared/site-features.ts";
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
  readonly allowedEvents: readonly StockItemEvent[];
  readonly attributes: readonly InspectedAttribute[];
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

const itemOptionsQuery = (id: number) =>
  selectedAttributeOptions("stock_item", [id]).select((link) => ({
    attributeName: link.option.attribute.name,
    id: link.option.id,
    optionText: link.option.text,
  }));

const locationOptionsQuery = (id: number) =>
  from(tables.attribute_option_links)
    .where({ entityId: id, entityType: "stock_location" })
    .sortedBy("optionId")
    .pick("optionId");

const attributeReads = <Row>(
  query: (id: number) => RowsStatement<Row>,
  id: number,
) => (siteFeatures().attributes ? ([query(id)] as const) : ([] as const));

const inspectStockItem = async (
  id: number,
): Promise<InspectedStockItem | null> => {
  const [itemRows, locations, links, kitItems, options = []] =
    await readBatchPrimary([
      itemRecords.byId(id).everyColumn(),
      from(tables.stock_locations).pick("id", "name", "path", "status"),
      allKitLinksQuery(),
      kitItemChoicesQuery(),
      ...attributeReads(itemOptionsQuery, id),
    ]);
  const stored = itemRows[0];
  if (stored === undefined) return null;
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
    allowedEvents: STOCK_ITEM_MACHINE.eventsFrom(stored.status),
    attributes: options.map((option) =>
      pick(option, ["attributeName", "optionText"]),
    ),
    item: {
      ...stored,
      attributeOptionIds: options
        .map((option) => option.id)
        .toSorted((a, b) => a - b),
    },
    kind: "stock_item",
    kitRollup: kitRollupFor(
      id,
      byId(kitItems),
      links,
      settingsRead.warehouseReservedReady,
    ),
    location: requiredMapValue(byId(locations), stored.locationId),
  };
};

const inspectStockLocation = async (
  id: number,
): Promise<InspectedStockLocation | null> => {
  const [locationRows, binItems, locations, onHandItems, links, options = []] =
    await readBatchPrimary([
      recordsOf(tables.stock_locations).byId(id).everyColumn(),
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
      ...capacityReads(),
      ...attributeReads(locationOptionsQuery, id),
    ]);
  const location = locationRows[0];
  if (location === undefined) return null;
  return {
    allowedEvents: STOCK_LOCATION_MACHINE.eventsFrom(location.status),
    capacity: requiredMapValue(
      locationCapacities(locations, onHandItems, links, new Set([id])),
      id,
    ),
    expectedItems: binItems
      .toSorted((a, b) => a.sku.localeCompare(b.sku))
      .map((item) => ({ ...item, locationPath: location.path })),
    kind: "stock_location",
    location: {
      ...location,
      attributeOptionIds: options.map((option) => option.optionId),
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
