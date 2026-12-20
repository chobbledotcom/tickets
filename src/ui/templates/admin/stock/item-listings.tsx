/** Links between listings, stock items and pools. */

import type {
  ListingStockMember,
  StockItemListingMember,
} from "#db/stock/item-listings.ts";
import type { LinkOptionChoice } from "#db/stock/link-writes.ts";
import type {
  ListingPoolMember,
  StockPoolListingMember,
} from "#db/stock/pool-listings.ts";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface.ts";
import type { StockCollectionSummary } from "#shared/stock/calculators.ts";
import { EMPTY_STOCK_FILTERS, stockFilterHref } from "#shared/stock/filters.ts";
import type { PoolSupplyCounts } from "#shared/stock/pools.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { recordLinkColumn } from "#templates/admin/resource-pages.tsx";
import {
  detachLinkColumn,
  formatStockItemChoice,
  LinkSection,
  type LinkSectionLabels,
  quantityRequiredColumn,
  type StockItemChoice,
  stockLinkTable,
  stockMemberColumns,
} from "#templates/admin/stock/link-section.tsx";
import { StockSummaryBanner } from "#templates/admin/stock/metrics.tsx";
import { Panel } from "#templates/components/dashboard.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";

export const poolSupplyLabels = [
  ["stock.pool.usable", (row: PoolSupplyCounts) => row.usableCount],
  [
    "stock.pool.out_of_service",
    (row: PoolSupplyCounts) => row.outOfServiceCount,
  ],
] as const;

/* jscpd:ignore-start -- static data, not code */
const LISTING_LINK_LABELS: LinkSectionLabels = {
  attach: "stock.listings.attach",
  choiceFieldName: "listingId",
  choiceLabel: "stock.item.listing",
  choosePrompt: "stock.listings.choose_listing",
  emptyKey: "stock.listings.none",
  heading: "stock.listings.heading",
  quantityKey: "stock.listings.per_ticket",
};

const LISTING_STOCK_LABELS: LinkSectionLabels = {
  attach: "stock.listing_stock.attach",
  choiceFieldName: "stockItemId",
  choiceLabel: "stock.listing_stock.item",
  choosePrompt: "stock.listing_stock.choose_item",
  emptyKey: "stock.listing_stock.none",
  heading: "stock.listing_stock.heading",
  quantityKey: "stock.listings.per_ticket",
};

const POOL_LABELS: LinkSectionLabels = {
  attach: "stock.listing_stock.attach_pool",
  choiceFieldName: "poolId",
  choiceLabel: "stock.item.pool",
  choosePrompt: "stock.listing_stock.choose_pool",
  emptyKey: "stock.listing_stock.pools_none",
  heading: "stock.listing_stock.pools_heading",
  quantityKey: "stock.listings.per_ticket",
};
/* jscpd:ignore-end */

type LinkedListing = StockItemListingMember | StockPoolListingMember;

const detachListingColumn = (fromSide?: "listing") =>
  detachLinkColumn<LinkedListing | ListingStockMember | ListingPoolMember>(
    (row) =>
      "poolId" in row
        ? adminPath("stockPoolListingDetach", {
            id: row.poolId,
            listingId: row.listingId,
          })
        : adminPath("stockItemListingDetach", {
            id: row.stockItemId,
            listingId: row.listingId,
          }),
    fromSide,
  );

const linkedListingsTable = stockLinkTable<LinkedListing>(
  [
    recordLinkColumn(
      "stock.item.listing",
      "listing",
      (row) => row.listingId,
      (row) => row.listingName,
    ),
    quantityRequiredColumn(LISTING_LINK_LABELS.quantityKey),
  ],
  detachListingColumn(),
);

const listingStockTable = defineTable<ListingStockMember>([
  ...stockMemberColumns<ListingStockMember>(LISTING_STOCK_LABELS.quantityKey),
  detachListingColumn("listing"),
]);

const listingPoolTable = defineTable<ListingPoolMember>([
  recordLinkColumn(
    "stock.item.pool",
    "stockPool",
    (row: ListingPoolMember) => row.poolId,
    (row) => row.poolName,
  ),
  quantityRequiredColumn(POOL_LABELS.quantityKey),
  ...poolSupplyLabels.map(([label, count]) =>
    translatedTableColumn(label, count),
  ),
  detachListingColumn("listing"),
]);

export const StockListingsPanel = ({
  attachAction,
  attachableListings,
  linkedListings,
}: {
  attachAction: string;
  attachableListings: readonly LinkOptionChoice[];
  linkedListings: readonly LinkedListing[];
}): JSX.Element => (
  <LinkSection
    attachAction={attachAction}
    choices={attachableListings}
    labels={LISTING_LINK_LABELS}
    rows={linkedListings}
    table={linkedListingsTable()}
  />
);

/** The linked stock section rendered on one listing's Stock tab. */
export const ListingStockPanel = ({
  attachableItems,
  attachablePools,
  linkedItems,
  linkedPools,
  listingId,
  summary,
}: {
  attachableItems: readonly StockItemChoice[];
  attachablePools: readonly LinkOptionChoice[];
  linkedItems: readonly ListingStockMember[];
  linkedPools: readonly ListingPoolMember[];
  listingId: number;
  summary: StockCollectionSummary;
}): JSX.Element => (
  <div class="record-sheet-document stock-work">
    <LinkSection
      attachAction={adminPath("listingStock", { id: listingId })}
      choices={attachableItems}
      formatChoice={formatStockItemChoice}
      labels={LISTING_STOCK_LABELS}
      rows={linkedItems}
      table={listingStockTable}
    />
    <LinkSection
      attachAction={adminPath("listingStockPoolAttach", { id: listingId })}
      choices={attachablePools}
      labels={POOL_LABELS}
      rows={linkedPools}
      table={listingPoolTable}
    />
    {linkedItems.length > 0 && (
      <Panel
        action={{
          href: stockFilterHref(adminPath("stockItems", {}), {
            ...EMPTY_STOCK_FILTERS,
            listingId,
          }),
          label: t("stock.listing_stock.view_in_stock"),
        }}
        title={t("stock.listing_stock.totals")}
      >
        <StockSummaryBanner summary={summary} />
      </Panel>
    )}
  </div>
);
