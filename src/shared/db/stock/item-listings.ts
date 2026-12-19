/**
 * Stock item to listing link operations (`stock_item_listings`).
 *
 * One stock item can fulfill multiple listings, each with its own required
 * quantity per booking. All link checks run inside `withTransaction`.
 */

import type { TxScope } from "#db/client.ts";
import { readBatchOn, readBatchPrimary } from "#db/read.ts";
import { recordsOf } from "#db/record-table.ts";
import { among, not, notInQuery } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { packedKitLinksQuery } from "#db/stock/accessories.ts";
import { stockHeld } from "#db/stock/attribute-snapshot.ts";
import {
  commitLinkWrite,
  hasLinksFor,
  itemSummaryQuery,
  multiUnitLinkCheck,
  pairLinkOps,
  requireAttachPair,
  type StockMemberSummary,
} from "#db/stock/link-writes.ts";
import { insertInto } from "#db/write.ts";
import type { Result } from "#shared/result.ts";
import { summarizeStockCollection } from "#shared/stock/calculators.ts";
import { effectiveStockStatus } from "#shared/stock/holds.ts";
import {
  attachItemListingRefusalOrNull,
  type StockItemListingFailure,
  updateItemListingRefusalOrNull,
} from "#shared/stock/item-listings.ts";
import { STOCK_ITEM_MACHINE } from "#shared/stock/machines.ts";

const linksTable = tables.stock_item_listings;
const itemsTable = tables.stock_items;

export type StockItemListing = DecodedRowOf<"stock_item_listings">;

/** One linked listing on a stock item Overview. */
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

const listingLinksWithNames = (stockItemId?: number) => {
  const base = from(linksTable, { listing: {} });
  const scoped = stockItemId === undefined ? base : base.where({ stockItemId });
  return scoped.sortedBy("listingId").select((link) => ({
    listingId: link.listingId,
    listingName: link.listing.name,
    quantityRequired: link.quantityRequired,
    stockItemId: link.stockItemId,
  }));
};

/** Every item-to-listing name pair for the stock list table. */
export const allItemListingLinksQuery = () => listingLinksWithNames();

/** The listings that one item supplies. */
export const itemListingsQuery = (stockItemId: number) =>
  listingLinksWithNames(stockItemId);

const linkedStockItemsQuery = (listingId: number) =>
  from(linksTable, { stockItem: { location: {} } })
    .where({ listingId })
    .sortedBy("stockItemId")
    .select((link) => {
      const item = link.stockItem;
      return {
        heightMm: item.heightMm,
        held: stockHeld("stock_item", link.stockItemId),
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

/** Read one listing's linked stock items, attachable choices, and calculated
 *  stock summary in one primary batch. */
export const listingStockData = async (listingId: number) => {
  const [linkedItems, attachableItems, packedLinks] = await readBatchPrimary([
    linkedStockItemsQuery(listingId),
    attachableStockItemsQuery(listingId),
    packedKitLinksQuery(),
  ]);
  return {
    attachableItems,
    linkedItems: linkedItems.map(({ held, ...item }) => ({
      ...item,
      status: effectiveStockStatus(item.status, Boolean(held)),
    })),
    summary: summarizeStockCollection(linkedItems, packedLinks),
  };
};

/** Read one item's listing links on the primary, or null when missing. */
export const getStockItemListings = async (
  stockItemId: number,
): Promise<StockItemListing[] | null> => {
  const [exists, listings] = await readBatchPrimary([
    recordsOf(itemsTable).byId(stockItemId).probe(),
    from(linksTable).where({ stockItemId }).sortedBy("listingId").everyColumn(),
  ]);
  return exists.length === 0 ? null : listings;
};

/** Transactional reader, updater, and detachers for `stock_item_listings`. */
export const listingLinkOps = pairLinkOps(linksTable, "listing", (scoped) =>
  scoped.select((link) => ({
    itemName: link.stockItem.name,
    itemTrackingMode: link.stockItem.trackingMode,
    targetName: link.listing.name,
  })),
);

type ListingLinkSaveResult = Promise<
  Result<StockItemListing, StockItemListingFailure>
>;

type PreparedListingLink =
  | { readonly refusal: StockItemListingFailure }
  | { readonly itemName: string; readonly targetName: string };

const listingLinkCommand =
  (
    verb: "attached" | "updated",
    prepare: (
      tx: TxScope,
      stockItemId: number,
      listingId: number,
      quantityRequired: number,
    ) => Promise<PreparedListingLink>,
    write: (
      stockItemId: number,
      listingId: number,
      quantityRequired: number,
    ) => Parameters<TxScope["execute"]>[0],
  ) =>
  (
    stockItemId: number,
    listingId: number,
    quantityRequired: number,
  ): ListingLinkSaveResult =>
    commitLinkWrite({
      kind: "listing",
      run: async (tx) => {
        const planned = await prepare(
          tx,
          stockItemId,
          listingId,
          quantityRequired,
        );
        return "refusal" in planned
          ? planned
          : {
              ...planned,
              row: { listingId, quantityRequired, stockItemId },
              write: write(stockItemId, listingId, quantityRequired),
            };
      },
      verb,
    });

/** Link `listingId` to `stockItemId` inside a write transaction. */
export const attachStockItemListing = listingLinkCommand(
  "attached",
  async (tx, stockItemId, listingId, quantityRequired) => {
    const [items, listings, existing] = await readBatchOn(tx, [
      itemSummaryQuery(stockItemId),
      from(tables.listings).where({ id: listingId }).pick("id", "name"),
      from(linksTable).where({ listingId, stockItemId }).probe(),
    ]);
    const pair = requireAttachPair(items, listings, "listing_missing");
    if ("refusal" in pair) return pair;
    const { item, target: listing } = pair;
    const refusal = attachItemListingRefusalOrNull({
      alreadyAttached: existing.length > 0,
      item,
      quantityRequired,
    });
    return refusal !== null
      ? { refusal }
      : { itemName: item.name, targetName: listing.name };
  },
  (stockItemId, listingId, quantityRequired) =>
    insertInto(linksTable, { listingId, quantityRequired, stockItemId }),
);

/** Update the required quantity of an existing listing link. */
export const updateStockItemListing = listingLinkCommand(
  "updated",
  async (tx, stockItemId, listingId, quantityRequired) => {
    const stored = await listingLinkOps.read(tx, stockItemId, listingId);
    if (stored === undefined) return { refusal: "notFound" };
    const refusal = updateItemListingRefusalOrNull({
      item: { trackingMode: stored.itemTrackingMode },
      quantityRequired,
    });
    return refusal !== null
      ? { refusal }
      : { itemName: stored.itemName, targetName: stored.targetName };
  },
  (stockItemId, listingId, quantityRequired) =>
    listingLinkOps.update(stockItemId, listingId, { quantityRequired }),
);
