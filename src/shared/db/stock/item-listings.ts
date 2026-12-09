/**
 * Stock item to listing link operations (`stock_item_listings`).
 *
 * One stock item can fulfill multiple listings, each with its own required
 * quantity per booking. All link checks run inside `withTransaction`.
 */

import type { TxScope } from "#db/client.ts";
import { readBatchOn, readBatchPrimary } from "#db/read.ts";
import { existsOn, recordsOf } from "#db/record-table.ts";
import { and, equal, greaterThan } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import {
  commitLinkWrite,
  itemSummaryQuery,
  pairLinkOps,
  requireAttachPair,
} from "#db/stock/link-writes.ts";
import { insertInto } from "#db/write.ts";
import type { Result } from "#shared/result.ts";
import {
  attachItemListingRefusalOrNull,
  type StockItemListingFailure,
  updateItemListingRefusalOrNull,
} from "#shared/stock/item-listings.ts";
import { UNIT_QUANTITY } from "#shared/stock/primitives.ts";

const linksTable = tables.stock_item_listings;
const itemsTable = tables.stock_items;

export type StockItemListing = DecodedRowOf<"stock_item_listings">;

/** One linked listing shown on a stock item's Edit tab. */
export type StockItemListingMember = StockItemListing & {
  readonly listingName: string;
};

/** Whether a stock item is linked to any listing. */
export const hasListingLinks = (tx: TxScope, id: number): Promise<boolean> =>
  existsOn(tx, from(linksTable).where({ stockItemId: id }));

/** Whether any listing link requires more than 1 unit of this stock item. */
export const hasMultiUnitListingLink = (
  tx: TxScope,
  id: number,
): Promise<boolean> =>
  existsOn(
    tx,
    from(linksTable).where((link) =>
      and(
        equal(link.stockItemId, id),
        greaterThan(link.quantityRequired, UNIT_QUANTITY),
      ),
    ),
  );

/** Every item-to-listing name pair for the stock list table. */
export const allItemListingLinksQuery = () =>
  from(linksTable, { listing: {} })
    .sortedBy("listingId")
    .select((link) => ({
      listingName: link.listing.name,
      stockItemId: link.stockItemId,
    }));

/** One item's linked listings for its Edit tab. */
export const itemListingsQuery = (stockItemId: number) =>
  from(linksTable, { listing: {} })
    .where({ stockItemId })
    .sortedBy("listingId")
    .select((link) => ({
      listingId: link.listingId,
      listingName: link.listing.name,
      quantityRequired: link.quantityRequired,
      stockItemId: link.stockItemId,
    }));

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

const saveListingLink = (
  stockItemId: number,
  listingId: number,
  quantityRequired: number,
  verb: "attached" | "updated",
  prepare: (tx: TxScope) => Promise<PreparedListingLink>,
  write: Parameters<TxScope["execute"]>[0],
): ListingLinkSaveResult =>
  commitLinkWrite({
    kind: "listing",
    run: async (tx) => {
      const planned = await prepare(tx);
      return "refusal" in planned
        ? planned
        : {
            ...planned,
            row: { listingId, quantityRequired, stockItemId },
            write,
          };
    },
    verb,
  });

/** Link `input.listingId` to `stockItemId` inside a write transaction. */
export const attachStockItemListing = (
  stockItemId: number,
  input: { readonly listingId: number; readonly quantityRequired: number },
): ListingLinkSaveResult =>
  saveListingLink(
    stockItemId,
    input.listingId,
    input.quantityRequired,
    "attached",
    async (tx) => {
      const [items, listings, existing] = await readBatchOn(tx, [
        itemSummaryQuery(stockItemId),
        from(tables.listings).where({ id: input.listingId }).pick("id", "name"),
        from(linksTable)
          .where({ listingId: input.listingId, stockItemId })
          .probe(),
      ]);
      const pair = requireAttachPair(items, listings, "listing_missing");
      if ("refusal" in pair) return pair;
      const { item, target: listing } = pair;
      const refusal = attachItemListingRefusalOrNull({
        alreadyAttached: existing.length > 0,
        item,
        quantityRequired: input.quantityRequired,
      });
      return refusal !== null
        ? { refusal }
        : { itemName: item.name, targetName: listing.name };
    },
    insertInto(linksTable, {
      listingId: input.listingId,
      quantityRequired: input.quantityRequired,
      stockItemId,
    }),
  );

/** Update the required quantity of an existing listing link. */
export const updateStockItemListing = (
  stockItemId: number,
  listingId: number,
  quantityRequired: number,
): ListingLinkSaveResult =>
  saveListingLink(
    stockItemId,
    listingId,
    quantityRequired,
    "updated",
    async (tx) => {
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
    listingLinkOps.update(stockItemId, listingId, { quantityRequired }),
  );
