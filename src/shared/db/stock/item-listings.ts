/**
 * Stock item to listing link operations (`stock_item_listings`).
 *
 * One stock item can fulfill multiple listings, each with its own required
 * quantity per booking. All link checks run inside `withTransaction`.
 */

import { readBatchPrimary } from "#db/read.ts";
import { among, not, notInQuery } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { packedKitLinksQuery } from "#db/stock/accessories.ts";
import {
  hasLinksFor,
  itemSummaryQuery,
  multiUnitLinkCheck,
  type StockMemberSummary,
} from "#db/stock/link-writes.ts";
import { listingLinkResource } from "#db/stock/listing-links.ts";
import { listingPoolReads, withPoolSupplyCounts } from "#db/stock/pools.ts";
import { summarizeStockCollection } from "#shared/stock/calculators.ts";
import {
  attachItemListingRefusalOrNull,
  updateItemListingRefusalOrNull,
} from "#shared/stock/item-listings.ts";
import { STOCK_ITEM_MACHINE } from "#shared/stock/machines.ts";

const linksTable = tables.stock_item_listings;
const itemsTable = tables.stock_items;

const itemListingResource = listingLinkResource(linksTable, {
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

export type StockItemListing = DecodedRowOf<"stock_item_listings">;

/** One linked listing on a stock item Overview.
 *  @unread-fields dynamic-read: listingName is read via linkedListingsLinkTable. */
export type StockItemListingMember = StockItemListing & {
  readonly listingName: string;
};

/** One linked stock item shown on a listing's Stock tab. */
export type ListingStockMember = StockItemListing & StockMemberSummary;

/** Whether a stock item is linked to any listing. */
export const hasListingLinks = hasLinksFor((stockItemId) =>
  from(linksTable).where({ stockItemId }),
);

/** Whether any listing link requires more than 1 unit of this stock item. */
export const hasMultiUnitListingLink = multiUnitLinkCheck(
  () => from(linksTable),
  (link) => link.stockItemId,
);

/** Every item-to-listing name pair for the stock list table. */
export const allItemListingLinksQuery = () => itemListingResource.withNames();

/** The listings that one item supplies. */
export const itemListingsQuery = (stockItemId: number) =>
  itemListingResource.withNames(stockItemId);

const linkedStockItemsQuery = (listingId: number) =>
  from(linksTable, { stockItem: { location: {} } })
    .where({ listingId })
    .sortedBy("stockItemId")
    .select((link) => {
      const item = link.stockItem;
      return {
        heightMm: item.heightMm,
        id: link.stockItemId,
        itemId: link.stockItemId,
        lengthMm: item.lengthMm,
        listingId: link.listingId,
        locationId: item.locationId,
        locationPath: item.location.path,
        name: item.name,
        quantity: item.quantity,
        quantityRequired: link.quantityRequired,
        sku: item.sku,
        status: item.status,
        stockItemId: link.stockItemId,
        trackingMode: item.trackingMode,
        weightG: item.weightG,
        widthMm: item.widthMm,
      };
    });

const attachableStockItemsQuery = (listingId: number) =>
  from(itemsTable)
    .where((item) => [
      not(among(item.status, STOCK_ITEM_MACHINE.deletableStatuses)),
      notInQuery(item.id, itemListingResource.linkedParentIds(listingId)),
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
    packedKitLinksQuery(),
    ...listingPoolReads(listingId),
  ]);
  return {
    attachableItems,
    attachablePools,
    linkedItems,
    linkedPools: withPoolSupplyCounts(rawLinkedPools, poolItems),
    summary: summarizeStockCollection(linkedItems, packedLinks),
  };
};

/** Read one item's listing links on the primary, or null when missing. */
export const getStockItemListings = itemListingResource.getLinks;

/** Transactional reader, updater, and detachers for `stock_item_listings`. */
export const listingLinkOps = itemListingResource.ops;

/** Link `listingId` to `stockItemId` inside a write transaction. */
export const attachStockItemListing = itemListingResource.attach;

/** Update the required quantity of an existing listing link. */
export const updateStockItemListing = itemListingResource.update;
