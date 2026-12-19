/**
 * Stock item to listing link operations (`stock_item_listings`).
 *
 * One stock item can fulfill multiple listings, each with its own required
 * quantity per booking. All link checks run inside `withTransaction`.
 */

import { columnsNamed } from "#db/picked-columns.ts";
import { readBatchPrimary } from "#db/read.ts";
import { among, not, notInQuery } from "#db/select/expression.ts";
import { from, fromWhereEqual } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import {
  packedKitLinksQuery,
  STOCK_MEASURE_COLUMNS,
} from "#db/stock/accessories.ts";
import { stockHeld } from "#db/stock/attribute-snapshot.ts";
import {
  itemSummaryQuery,
  multiUnitLinkQuery,
  type StockMemberSummary,
} from "#db/stock/link-writes.ts";
import { listingLinkResource } from "#db/stock/listing-links.ts";
import { listingPoolReads, withPoolSupplyCounts } from "#db/stock/pools.ts";
import { summarizeStockCollection } from "#shared/stock/calculators.ts";
import { effectiveStockStatus } from "#shared/stock/holds.ts";
import {
  attachItemListingRefusalOrNull,
  type NamedListingLink,
  updateItemListingRefusalOrNull,
} from "#shared/stock/item-listings.ts";
import { STOCK_ITEM_MACHINE } from "#shared/stock/machines.ts";

const linksTable = tables.stock_item_listings;
const itemsTable = tables.stock_items;

export const itemListingLinks = listingLinkResource.stock_item_listings({
  checkAttach: (item, alreadyAttached, quantityRequired) =>
    attachItemListingRefusalOrNull({ alreadyAttached, item, quantityRequired }),
  checkUpdate: (stored, quantityRequired) =>
    updateItemListingRefusalOrNull({
      item: { trackingMode: stored.itemTrackingMode },
      quantityRequired,
    }),
  parentQuery: itemSummaryQuery,
  parentTable: itemsTable,
});

type StockItemListing = DecodedRowOf<"stock_item_listings">;

/** One linked listing on a stock item Overview. */
export type StockItemListingMember = StockItemListing & NamedListingLink;

/** One linked stock item shown on a listing's Stock tab. */
export type ListingStockMember = StockItemListing & StockMemberSummary;

/** Listing links for one stock item (concrete or correlated id). */
export const itemListingLinksQuery = fromWhereEqual(
  linksTable,
  (link) => link.stockItemId,
);

/** Listing links requiring more than 1 unit of one stock item. */
export const multiUnitListingLinkQuery = multiUnitLinkQuery(
  from(linksTable),
  (link) => link.stockItemId,
);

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

const attachableStockItemsQuery = (listingId: number) =>
  from(itemsTable)
    .where((item) => [
      not(among(item.status, STOCK_ITEM_MACHINE.deletableStatuses)),
      notInQuery(item.id, itemListingLinks.linkedParentIds(listingId)),
    ])
    .sortedBy("id")
    .pick("id", "name", "sku");

/** Read one listing's linked stock items, linked pools, attachable choices,
 *  and calculated stock summary in one primary batch. */
export const listingStockData = async (listingId: number) => {
  const [
    linkedItems,
    attachableItems,
    packedLinks,
    rawLinkedPools,
    attachablePools,
    poolItems,
  ] = await readBatchPrimary([
    linkedStockItemsQuery(listingId),
    attachableStockItemsQuery(listingId),
    packedKitLinksQuery(itemListingLinks.linkedParentIds(listingId)),
    ...listingPoolReads(listingId),
  ]);
  return {
    attachableItems,
    attachablePools,
    linkedItems: linkedItems.map(({ held, ...item }) => ({
      ...item,
      status: effectiveStockStatus(item.status, Boolean(held)),
    })),
    linkedPools: withPoolSupplyCounts(rawLinkedPools, poolItems),
    summary: summarizeStockCollection(linkedItems, packedLinks),
  };
};
