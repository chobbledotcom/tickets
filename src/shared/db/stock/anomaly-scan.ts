/** Bounded live-database scans for impossible warehouse states on `/admin/schema`. */

import { queryAllPrimary } from "#db/client.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql, sqlList } from "#db/sql.ts";
import type {
  SchemaAnomaly,
  SchemaAnomalyKey,
} from "#shared/schema-atlas/types.ts";
import type { KitEdge } from "#shared/stock/accessories.ts";
import {
  invalidStockLocationParentIds,
  type LocationTreeCheckRow,
  stockAccessoryCycleRecords,
} from "#shared/stock/anomalies.ts";
import {
  STOCK_ITEM_MACHINE,
  STOCK_LOCATION_EMPTY_STATUSES,
} from "#shared/stock/machines.ts";
import { UNIT_QUANTITY, UNIT_TRACKING_MODE } from "#shared/stock/primitives.ts";

type IdStatusRow = { readonly id: number; readonly status?: string };
type PairRow = { readonly label: string };

const scanLocationParents = async (limit: number): Promise<SchemaAnomaly[]> =>
  invalidStockLocationParentIds(
    await queryAllPrimary<LocationTreeCheckRow>(
      from(tables.stock_locations)
        .orderBy((loc) => [loc.id])
        .pick("id", "kind", "parentId", "path"),
    ),
  )
    .slice(0, limit)
    .map((id) => ({
      key: "stock_location_invalid_parent",
      recordId: `stock_location:${id}`,
    }));

const scanIdRows = async (
  key: SchemaAnomalyKey,
  prefix: "stock_item" | "stock_location",
  statement: SqlStatement,
): Promise<SchemaAnomaly[]> =>
  (await queryAllPrimary<IdStatusRow>(statement)).map((row) => ({
    key,
    recordId: `${prefix}:${row.id}`,
    ...(row.status === undefined ? {} : { state: row.status }),
  }));

const scanRetiredNonEmptyLocations = (
  limit: number,
): Promise<SchemaAnomaly[]> =>
  scanIdRows(
    "stock_location_retired_non_empty",
    "stock_location",
    sql`SELECT id, status
          FROM stock_locations
         WHERE status IN (${sqlList(STOCK_LOCATION_EMPTY_STATUSES)})
           AND (
             EXISTS (SELECT 1 FROM stock_locations AS child WHERE child.parent_id = stock_locations.id)
             OR EXISTS (SELECT 1 FROM stock_items AS item WHERE item.location_id = stock_locations.id)
           )
         ORDER BY id
         LIMIT ${limit}`,
  );

const scanMissingItemLocations = (limit: number): Promise<SchemaAnomaly[]> =>
  scanIdRows(
    "stock_item_missing_location",
    "stock_item",
    sql`SELECT id
          FROM stock_items
         WHERE NOT EXISTS (
           SELECT 1 FROM stock_locations WHERE stock_locations.id = stock_items.location_id
         )
         ORDER BY id
         LIMIT ${limit}`,
  );

const scanRetiredItemsWithLinks = (limit: number): Promise<SchemaAnomaly[]> =>
  scanIdRows(
    "stock_item_retired_with_links",
    "stock_item",
    sql`SELECT id, status
          FROM stock_items
         WHERE status IN (${sqlList(STOCK_ITEM_MACHINE.deletableStatuses)})
           AND (
             EXISTS (
               SELECT 1 FROM stock_item_accessories AS acc
                WHERE acc.parent_item_id = stock_items.id
                   OR acc.accessory_item_id = stock_items.id
             )
             OR EXISTS (
               SELECT 1 FROM stock_item_listings AS link
                WHERE link.stock_item_id = stock_items.id
             )
           )
         ORDER BY id
         LIMIT ${limit}`,
  );

const scanAccessoryCycles = async (limit: number): Promise<SchemaAnomaly[]> => {
  const edges = await queryAllPrimary<KitEdge>(
    sql`SELECT parent_item_id AS parentItemId,
               accessory_item_id AS accessoryItemId
          FROM stock_item_accessories
         ORDER BY parent_item_id, accessory_item_id`,
  );
  return stockAccessoryCycleRecords(edges)
    .slice(0, limit)
    .map((pair) => ({
      key: "stock_accessory_cycle",
      recordId: `stock_accessory:${pair}`,
    }));
};

const scanUnitLinkQuantities = (limit: number): Promise<SchemaAnomaly[]> =>
  scanIdRows(
    "stock_unit_link_quantity",
    "stock_item",
    sql`SELECT id
          FROM stock_items
         WHERE tracking_mode = ${UNIT_TRACKING_MODE}
           AND (
             EXISTS (
               SELECT 1 FROM stock_item_accessories AS acc
                WHERE acc.accessory_item_id = stock_items.id
                  AND acc.quantity_required > ${UNIT_QUANTITY}
             )
             OR EXISTS (
               SELECT 1 FROM stock_item_listings AS link
                WHERE link.stock_item_id = stock_items.id
                  AND link.quantity_required > ${UNIT_QUANTITY}
             )
           )
         ORDER BY id
         LIMIT ${limit}`,
  );

const scanDanglingLinks = async (limit: number): Promise<SchemaAnomaly[]> =>
  (
    await queryAllPrimary<PairRow>(
      sql`SELECT label FROM (
            SELECT 'stock_accessory:' || acc.parent_item_id || '->' || acc.accessory_item_id AS label
              FROM stock_item_accessories AS acc
             WHERE NOT EXISTS (SELECT 1 FROM stock_items WHERE id = acc.parent_item_id)
                OR NOT EXISTS (SELECT 1 FROM stock_items WHERE id = acc.accessory_item_id)
            UNION ALL
            SELECT 'stock_listing:' || link.stock_item_id || '->' || link.listing_id AS label
              FROM stock_item_listings AS link
             WHERE NOT EXISTS (SELECT 1 FROM stock_items WHERE id = link.stock_item_id)
                OR NOT EXISTS (SELECT 1 FROM listings WHERE id = link.listing_id)
          )
          ORDER BY label
          LIMIT ${limit}`,
    )
  ).map((row) => ({
    key: "stock_dangling_link",
    recordId: row.label,
  }));

/** Run every warehouse schema anomaly scan in parallel, each bounded by `limit`. */
export const scanStockAnomalies = async (
  limit: number,
): Promise<SchemaAnomaly[]> =>
  (
    await Promise.all([
      scanLocationParents(limit),
      scanRetiredNonEmptyLocations(limit),
      scanMissingItemLocations(limit),
      scanRetiredItemsWithLinks(limit),
      scanAccessoryCycles(limit),
      scanUnitLinkQuantities(limit),
      scanDanglingLinks(limit),
    ])
  ).flat();
