// effects: pure
/** Linked listings on a stock item Overview and linked stock on a listing. */

import type {
  ListingStockMember,
  StockItemListingMember,
} from "#db/stock/item-listings.ts";
import type { StockItemOverview } from "#db/stock/item-reads.ts";
import type { LinkOptionChoice } from "#db/stock/link-writes.ts";
import type { ListingPoolMember } from "#db/stock/pools.ts";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface.ts";
import type { StockCollectionSummary } from "#shared/stock/calculators.ts";
import { EMPTY_STOCK_FILTERS, stockFilterHref } from "#shared/stock/filters.ts";
import { defineTable } from "#shared/tables/definition.ts";
import {
  detachLinkColumn,
  formatStockItemChoice,
  LinkSection,
  type LinkSectionLabels,
  namedLinkColumns,
  type StockItemChoice,
  stockLinkTable,
  stockMemberColumns,
  type TableRowsProps,
} from "#templates/admin/stock/link-section.tsx";
import { StockSummaryBanner } from "#templates/admin/stock/metrics.tsx";
import { propertyColumns } from "#templates/components/translated-table-column.ts";

/* jscpd:ignore-start -- static data, not code */
const LISTING_LINK_LABELS: LinkSectionLabels = {
  attach: "stock.listings.attach",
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

const LISTING_POOL_LABELS: LinkSectionLabels = {
  attach: "stock.listing_stock.attach_pool",
  choiceFieldName: "poolId",
  choiceLabel: "stock.listing_stock.pool",
  choosePrompt: "stock.listing_stock.choose_pool",
  emptyKey: "stock.listing_stock.pools_none",
  heading: "stock.listing_stock.pools_heading",
};
/* jscpd:ignore-end */

/** Shared linked-listings table builder for stock item and stock pool pages. */
export const linkedListingsLinkTable = <
  Row extends {
    readonly listingId: number;
    readonly listingName: string;
    readonly quantityRequired: number;
  },
>(
  detachAction: (row: Row) => string,
) =>
  stockLinkTable<Row>(
    namedLinkColumns<Row>(
      "stock.item.listing",
      "listing",
      (row) => row.listingId,
      (row) => row.listingName,
      (row) => row.quantityRequired,
    ),
    detachLinkColumn<Row>(detachAction),
  );

/** Build a detach POST URL for an item-listing or pool-listing link row. */
export const listingDetachAction =
  <Row extends { readonly listingId: number }>(
    route: "stockItemListingDetach" | "stockPoolListingDetach",
    parentIdOf: (row: Row) => number,
  ) =>
  (row: Row): string =>
    adminPath(route, { id: parentIdOf(row), listingId: row.listingId });

/** Detach URL for one stock item-to-listing link row. */
const itemListingDetachAction = listingDetachAction<{
  readonly listingId: number;
  readonly stockItemId: number;
}>("stockItemListingDetach", (row) => row.stockItemId);

/** Detach URL for one stock pool-to-listing link row. */
export const poolListingDetachAction = listingDetachAction<{
  readonly listingId: number;
  readonly poolId: number;
}>("stockPoolListingDetach", (row) => row.poolId);

/** Shared linked-listings panel rendered on stock item and stock pool Overviews. */
export const LinkedListingsSection = <Row,>({
  attachAction,
  attachableListings,
  rows,
  table,
}: TableRowsProps<Row> & {
  readonly attachAction: string;
  readonly attachableListings: readonly LinkOptionChoice[];
}): JSX.Element => (
  <LinkSection
    attachAction={attachAction}
    choices={attachableListings}
    labels={LISTING_LINK_LABELS}
    rows={rows}
    table={table}
  />
);

const linkedListingsTable = linkedListingsLinkTable<StockItemListingMember>(
  itemListingDetachAction,
);

const listingStockTable = defineTable<ListingStockMember>([
  ...stockMemberColumns<ListingStockMember>(),
  detachLinkColumn<ListingStockMember>(itemListingDetachAction, "listing"),
]);

const listingPoolTable = stockLinkTable<ListingPoolMember>(
  [
    ...namedLinkColumns<ListingPoolMember>(
      "stock.listing_stock.pool",
      "stockPool",
      (row) => row.poolId,
      (row) => row.poolName,
      (row) => row.quantityRequired,
    ),
    ...propertyColumns<ListingPoolMember, "outOfServiceCount" | "usableCount">([
      ["stock.pool.usable", "usableCount"],
      ["stock.pool.out_of_service", "outOfServiceCount"],
    ]),
  ],
  detachLinkColumn<ListingPoolMember>(poolListingDetachAction, "listing"),
);

/** The linked listings on a stock item Overview. */
export const StockItemListingsPanel = ({
  attachableListings,
  itemId,
  linkedListings,
}: Pick<StockItemOverview, "attachableListings" | "linkedListings"> & {
  itemId: number;
}): JSX.Element => (
  <LinkedListingsSection
    attachAction={adminPath("stockItemListingAttach", { id: itemId })}
    attachableListings={attachableListings}
    rows={linkedListings}
    table={linkedListingsTable()}
  />
);

/** The linked pools and stock items section rendered on one listing's Stock tab. */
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
  <>
    <LinkSection
      attachAction={adminPath("listingStockPoolAttach", { id: listingId })}
      choices={attachablePools}
      labels={LISTING_POOL_LABELS}
      rows={linkedPools}
      table={listingPoolTable()}
    />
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
