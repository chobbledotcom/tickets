// effects: pure
import type { BookingStock } from "#db/stock/booking-stock.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { recordLinkColumn } from "#templates/admin/resource-pages.tsx";
import type { StockItemChoice } from "#templates/admin/stock/link-section.tsx";
import {
  quantityColumn,
  translatedTableColumn,
} from "#templates/components/translated-table-column.ts";

type ReservedItem = Pick<
  BookingStock["reservations"][number],
  "name" | "sku" | "stockItemId" | "quantity"
>;
type Item = StockItemChoice | ReservedItem;

const itemLink: TableColumn<Item> = recordLinkColumn(
  "stock.listing_stock.item",
  "stockItem",
  (item) => ("stockItemId" in item ? item.stockItemId : item.id),
  (item) => item.name,
);

export const itemColumns = [
  itemLink,
  translatedTableColumn("stock.item.sku", (item: Item) => item.sku),
] as const;

export const reservedItemColumns = [
  ...itemColumns,
  quantityColumn("stock.item.quantity", (row: ReservedItem) => row.quantity),
] as const;
