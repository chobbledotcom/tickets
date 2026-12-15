import { hmacHash } from "#crypto/hashing.ts";
import { readBatchPrimary } from "#db/read.ts";
import { greaterThan, inStatement } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { sql, sqlList } from "#db/sql.ts";
import {
  activeAllocationsWithWindowsQuery,
  type BookingDateBounds,
} from "#db/stock/allocation-guards.ts";
import {
  DEMAND_COLUMNS,
  itemsAtLocations,
  type StockAtLocation,
  selectItemAtLocation,
} from "#db/stock/listing-links.ts";
import {
  checkedOutMapOf,
  checkedOutQuantitiesQuery,
} from "#db/stock/on-hand.ts";
import { byId, isNotNullish } from "#fp";
import { intervalBounds } from "#shared/dates.ts";
import type { BookingWindow } from "#shared/stock/allocations.ts";
import {
  isStockItemUsable,
  type StockItemAvailability,
} from "#shared/stock/machines.ts";
import { stockKeyText } from "#shared/stock/primitives.ts";

const PAGE_SIZE = 20;

export type StockPicker = {
  readonly after: number;
  readonly sku: string;
};

/** A pool needs all member statuses, but only named requirements need labels. */
export const demandReads = (listingIds: readonly number[]) => {
  const ids = sqlList(listingIds);
  const roots = sql`SELECT link.stock_item_id FROM stock_item_listings AS link
    WHERE link.listing_id IN (${ids})`;
  const poolMembers = sql`SELECT item.id FROM stock_items AS item
    JOIN stock_pool_listings AS link ON link.pool_id = item.pool_id
    WHERE link.listing_id IN (${ids})`;
  const needed = sql`WITH RECURSIVE needed(id) AS (
    ${roots} UNION ${poolMembers} UNION
    SELECT link.accessory_item_id FROM stock_item_accessories AS link
    JOIN needed ON needed.id = link.parent_item_id WHERE link.required_in_kit = 1
  ) SELECT id FROM needed`;
  const required = from(tables.stock_item_accessories)
    .where({ requiredInKit: 1 })
    .where((link) => inStatement(link.parentItemId, needed));
  const named = sql`${roots} UNION SELECT link.accessory_item_id
    FROM stock_item_accessories AS link WHERE link.required_in_kit = 1
    AND link.parent_item_id IN (${needed})`;
  return [
    from(tables.stock_items)
      .where((item) => inStatement(item.id, needed))
      .sortedBy("id")
      .pick(...DEMAND_COLUMNS),
    required.everyColumn(),
    from(tables.stock_items)
      .where((item) => inStatement(item.id, named))
      .pick("id", "name", "sku"),
  ] as const;
};

export const pickerQuery = async ({ after, sku }: StockPicker) => {
  const items = itemsAtLocations();
  const page =
    sku === ""
      ? items.where((item) => greaterThan(item.id, after))
      : items.where({ skuIndex: await hmacHash(stockKeyText(sku)) });
  return page
    .sortedBy("id")
    .limit(PAGE_SIZE + 1)
    .select(selectItemAtLocation);
};

const windowBoundsOf = (
  windows: readonly BookingWindow[],
): BookingDateBounds | undefined => {
  if (!windows.every(isNotNullish)) return;
  const { end, start } = intervalBounds(
    windows,
    (window) => window.startDay,
    (window) => window.endDay,
  );
  return { maxEndExclusive: end, minStart: start };
};

export const pickerAvailability = async (
  page: readonly StockAtLocation[],
  demand: readonly (StockItemAvailability & { readonly id: number })[],
  filter: StockPicker,
  windows: readonly BookingWindow[],
) => {
  const visible = page.slice(0, PAGE_SIZE);
  const next = page.length > PAGE_SIZE ? visible.at(-1)?.id : undefined;
  const shown = byId(visible);
  const suggested =
    filter.sku || filter.after
      ? []
      : demand
          .values()
          .filter((item) => !shown.has(item.id) && isStockItemUsable(item))
          .take(PAGE_SIZE)
          .map((item) => item.id)
          .toArray();
  const ids = [...shown.keys(), ...suggested];
  if (ids.length === 0)
    return {
      active: [],
      checkedOut: new Map<number, number>(),
      items: [],
      kitParents: new Set<number>(),
      next,
    };
  const [extra, active, checkedOut, kits] = await readBatchPrimary([
    itemsAtLocations().where({ id: suggested }).select(selectItemAtLocation),
    activeAllocationsWithWindowsQuery(ids, windowBoundsOf(windows)),
    checkedOutQuantitiesQuery(
      sql`SELECT item.id FROM stock_items AS item WHERE item.id IN (${sqlList(ids)})`,
    ),
    from(tables.stock_item_accessories)
      .where({ parentItemId: ids, requiredInKit: 1 })
      .groupBy((link) => [link.parentItemId])
      .pick("parentItemId"),
  ]);
  return {
    active,
    checkedOut: checkedOutMapOf(checkedOut),
    items: [...extra, ...visible],
    kitParents: new Set(kits.map((row) => row.parentItemId)),
    next,
  };
};
