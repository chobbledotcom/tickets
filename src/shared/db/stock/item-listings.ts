/**
 * Stock item to listing link operations (`stock_item_listings`).
 *
 * One stock item can fulfill multiple listings, each with its own required
 * quantity per booking. All link checks run inside `withTransaction`.
 */

import { projectPart } from "#db/fill-together.ts";
import { columnsNamed } from "#db/picked-columns.ts";
import { primaryBatchPart } from "#db/read.ts";
import { recordsOf } from "#db/record-table.ts";
import { among, not, notInQuery } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import {
  packedKitLinksQuery,
  STOCK_MEASURE_COLUMNS,
} from "#db/stock/accessories.ts";
import { stockHeld } from "#db/stock/attribute-snapshot.ts";
import {
  hasLinksFor,
  itemSummaryQuery,
  multiUnitLinkCheck,
  pairLinkOps,
  type StockMemberSummary,
} from "#db/stock/link-writes.ts";
import {
  listingKeys,
  listingLinkCommands,
  listingPair,
  namedListings,
} from "#db/stock/listing-links.ts";
import { listingPoolReads, totalsByPool } from "#db/stock/pool-listings.ts";
import { insertInto } from "#db/write.ts";
import { summarizeStockCollection } from "#shared/stock/calculators.ts";
import { effectiveStockStatus } from "#shared/stock/holds.ts";
import {
  attachItemListingRefusalOrNull,
  updateItemListingRefusalOrNull,
} from "#shared/stock/item-listings.ts";
import { STOCK_ITEM_MACHINE } from "#shared/stock/machines.ts";

const linksTable = tables.stock_item_listings;
const itemsTable = tables.stock_items;
const keys = listingKeys(linksTable, (stockItemId) => ({ stockItemId }));

export type StockItemListing = DecodedRowOf<"stock_item_listings">;

/** One linked listing on a stock item Overview. */
export type StockItemListingMember = StockItemListing & {
  readonly listingName: string;
};

/** One linked stock item shown on a listing's Stock tab. */
export type ListingStockMember = StockItemListing & StockMemberSummary;

/** Whether a stock item is linked to any listing. */
export const hasListingLinks = hasLinksFor(keys.scope);

/** Whether any listing link requires more than 1 unit of this stock item. */
export const hasMultiUnitListingLink = multiUnitLinkCheck(
  () => from(linksTable),
  (link) => link.stockItemId,
);

const listingLinksWithNames = (stockItemId?: number) => {
  const base = from(linksTable, { listing: {} });
  const scoped =
    stockItemId === undefined ? base : base.where(keys.parent(stockItemId));
  return namedListings(scoped, (link) => ({ stockItemId: link.stockItemId }));
};

/** Every item-to-listing name pair for the stock list table. */
export const allItemListingLinksQuery = () => listingLinksWithNames();

/** The listings that one item supplies. */
export const itemListingsQuery = (stockItemId: number) =>
  listingLinksWithNames(stockItemId);

const itemMeasures = columnsNamed(STOCK_MEASURE_COLUMNS);

const linkedStockItemsQuery = (listingId: number) =>
  from(linksTable, { stockItem: { location: {} } })
    .where({ listingId })
    .sortedBy("stockItemId")
    .select((link) => ({
      ...itemMeasures(link.stockItem),
      held: stockHeld("stock_item", link.stockItemId),
      itemId: link.stockItemId,
      listingId: link.listingId,
      locationPath: link.stockItem.location.path,
      quantityRequired: link.quantityRequired,
      stockItemId: link.stockItemId,
    }));

const attachableStockItemsQuery = (listingId: number) => {
  const linkedIds = from(linksTable)
    .where({ listingId })
    .values((link) => link.stockItemId);
  return from(itemsTable)
    .where((item) => [
      not(among(item.status, STOCK_ITEM_MACHINE.deletableStatuses)),
      notInQuery(item.id, linkedIds),
    ])
    .sortedBy("id")
    .pick("id", "name", "sku");
};

/** The stock links and their choices must come from the primary. */
export const listingStockPart = (listingId: number) => {
  const stock = primaryBatchPart([
    linkedStockItemsQuery(listingId),
    attachableStockItemsQuery(listingId),
    packedKitLinksQuery(),
    ...listingPoolReads(listingId),
  ]);
  return projectPart(
    stock,
    ([
      linkedItems,
      attachableItems,
      packedLinks,
      pools,
      attachablePools,
      members,
    ]) => {
      const totals = totalsByPool(members);
      return {
        attachableItems,
        attachablePools,
        linkedItems: linkedItems.map(({ held, ...item }) => ({
          ...item,
          status: effectiveStockStatus(item.status, Boolean(held)),
        })),
        linkedPools: pools.map((pool) => ({ ...pool, ...totals(pool.poolId) })),
        summary: summarizeStockCollection(linkedItems, packedLinks),
      };
    },
  );
};

const ops = pairLinkOps(
  linksTable,
  { listing: {}, stockItem: {} },
  keys.pair,
  (link) => ({
    ...listingPair(link.stockItem, link),
    itemTrackingMode: link.stockItem.trackingMode,
  }),
);

export const itemListingLinks = {
  ops,
  ...listingLinkCommands({
    checkAttach: (item, alreadyAttached, quantityRequired) =>
      attachItemListingRefusalOrNull({
        alreadyAttached,
        item,
        quantityRequired,
      }),
    checkUpdate: (stored, quantityRequired) =>
      updateItemListingRefusalOrNull({
        item: { trackingMode: stored.itemTrackingMode },
        quantityRequired,
      }),
    exists: (id) => recordsOf(itemsTable).byId(id).probe(),
    insert: (row: StockItemListing) => insertInto(linksTable, row),
    ops,
    parent: itemSummaryQuery,
    row: keys.row,
    scope: keys.scope,
    table: linksTable.name,
  }),
};
