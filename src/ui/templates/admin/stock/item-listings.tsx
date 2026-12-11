/**
 * Linked listings panel on a stock item Edit tab and linked stock panel on a
 * listing's Stock tab.
 */

import type {
  ListingStockMember,
  StockItemListingMember,
} from "#db/stock/item-listings.ts";
import type { StockItem } from "#db/stock/items.ts";
import type { LinkOptionChoice } from "#db/stock/link-writes.ts";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface.ts";
import type { StockCollectionSummary } from "#shared/stock/calculators.ts";
import { EMPTY_STOCK_FILTERS, stockFilterHref } from "#shared/stock/filters.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { recordLinkColumn } from "#templates/admin/resource-pages.tsx";
import {
  detachLinkColumn,
  formatStockItemChoice,
  LinkSection,
  type LinkSectionLabels,
  quantityRequiredColumn,
  type StockItemChoice,
  StockItemLinkSection,
  type StockItemLinkSectionLabels,
  stockMemberColumns,
} from "#templates/admin/stock/link-section.tsx";
import { StockSummaryBanner } from "#templates/admin/stock/metrics.tsx";

/* jscpd:ignore-start -- static data, not code */
const LISTING_LINK_LABELS: StockItemLinkSectionLabels = {
  attach: "stock.listings.attach",
  attachDestination: "stockItemListingAttach",
  choiceFieldName: "listingId",
  choiceLabel: "stock.item.listing",
  choosePrompt: "stock.listings.choose_listing",
  emptyKey: "stock.listings.none",
  heading: "stock.listings.heading",
};

const LISTING_STOCK_LABELS: LinkSectionLabels = {
  attach: "stock.listing_stock.attach",
  choiceFieldName: "stockItemId",
  choiceLabel: "stock.listing_stock.item",
  choosePrompt: "stock.listing_stock.choose_item",
  emptyKey: "stock.listing_stock.none",
  heading: "stock.listing_stock.heading",
};
/* jscpd:ignore-end */

const detachListingColumn = <
  Row extends { readonly listingId: number; readonly stockItemId: number },
>(
  fromSide?: "listing",
) =>
  detachLinkColumn<Row>(
    (row) =>
      adminPath("stockItemListingDetach", {
        id: row.stockItemId,
        listingId: row.listingId,
      }),
    fromSide,
  );

const linkedListingsTable = defineTable<StockItemListingMember>([
  recordLinkColumn(
    "stock.item.listing",
    "listing",
    (row) => row.listingId,
    (row) => row.listingName,
  ),
  quantityRequiredColumn((row) => row.quantityRequired),
  detachListingColumn(),
]);

const listingStockTable = defineTable<ListingStockMember>([
  ...stockMemberColumns<ListingStockMember>(),
  detachListingColumn("listing"),
]);

/** The linked listings section rendered on one stock item's Edit tab. */
export const StockItemListingsPanel = ({
  attachableListings,
  item,
  linkedListings,
}: {
  attachableListings: readonly LinkOptionChoice[];
  item: Pick<StockItem, "id" | "status">;
  linkedListings: readonly StockItemListingMember[];
}): JSX.Element => (
  <StockItemLinkSection
    choices={attachableListings}
    item={item}
    labels={LISTING_LINK_LABELS}
    rows={linkedListings}
    table={linkedListingsTable}
  />
);

/** The linked stock section rendered on one listing's Stock tab. */
export const ListingStockPanel = ({
  attachableItems,
  linkedItems,
  listingId,
  summary,
}: {
  attachableItems: readonly StockItemChoice[];
  linkedItems: readonly ListingStockMember[];
  listingId: number;
  summary: StockCollectionSummary;
}): JSX.Element => (
  <>
    {linkedItems.length > 0 ? (
      <>
        <StockSummaryBanner summary={summary} />
        <p>
          <a
            href={stockFilterHref(adminPath("stockItems", {}), {
              ...EMPTY_STOCK_FILTERS,
              listingId,
            })}
          >
            {t("stock.listing_stock.view_in_stock")}
          </a>
        </p>
      </>
    ) : null}
    <LinkSection
      attachAction={adminPath("listingStock", { id: listingId })}
      choices={attachableItems}
      formatChoice={formatStockItemChoice}
      labels={LISTING_STOCK_LABELS}
      rows={linkedItems}
      table={listingStockTable}
    />
  </>
);
