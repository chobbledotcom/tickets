/**
 * Linked listings panel on a stock item Edit tab. Shows listings that draw
 * from this stock item and a form to attach another listing.
 */

import type { StockItemListingMember } from "#db/stock/item-listings.ts";
import type { StockItem } from "#db/stock/items.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { recordLinkColumn } from "#templates/admin/resource-pages.tsx";
import {
  detachLinkColumn,
  type LinkOptionChoice,
  type LinkSectionLabels,
  quantityRequiredColumn,
  StockItemLinkSection,
} from "#templates/admin/stock/link-section.tsx";

/* jscpd:ignore-start -- static data, not code */
const LISTING_LINK_LABELS: LinkSectionLabels = {
  attach: "stock.listings.attach",
  attachDestination: "stockItemListingAttach",
  choiceFieldName: "listingId",
  choiceLabel: "stock.item.listing",
  choosePrompt: "stock.listings.choose_listing",
  emptyKey: "stock.listings.none",
  heading: "stock.listings.heading",
};
/* jscpd:ignore-end */

const linkedListingsTable = defineTable<StockItemListingMember>([
  recordLinkColumn(
    "stock.item.listing",
    "listing",
    (row) => row.listingId,
    (row) => row.listingName,
  ),
  quantityRequiredColumn((row) => row.quantityRequired),
  detachLinkColumn((row) =>
    adminPath("stockItemListingDetach", {
      id: row.stockItemId,
      listingId: row.listingId,
    }),
  ),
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
