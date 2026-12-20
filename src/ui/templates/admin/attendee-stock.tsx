import type { BookingStock } from "#db/stock/booking-stock.ts";
import { t } from "#i18n";
import type {
  BookingNeeds,
  NeededItem,
  NeededPool,
} from "#shared/stock/kit-counts.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { StockBookingSection } from "#templates/admin/attendee-detail.tsx";
import { recordLinkColumn } from "#templates/admin/resource-pages.tsx";
import { Panel } from "#templates/components/dashboard.tsx";
import { ErrorNote } from "#templates/components/error.tsx";
import { renderTable } from "#templates/components/table.tsx";
import {
  quantityColumn,
  translatedTableColumn,
} from "#templates/components/translated-table-column.ts";

const quantityNeeded = quantityColumn(
  "stock.booking.quantity",
  (row: NeededItem | NeededPool) => row.quantity,
);

const poolTable = defineTable<NeededPool>([
  recordLinkColumn(
    "stock.item.pool",
    "stockPool",
    (pool) => pool.id,
    (pool) => pool.name,
  ),
  quantityNeeded,
]);

const stockTable = defineTable<NeededItem>([
  recordLinkColumn(
    "stock.listing_stock.item",
    "stockItem",
    (item) => item.id,
    (item) => item.name,
  ),
  translatedTableColumn("stock.item.sku", (item) => item.sku),
  quantityNeeded,
]);

const stockTableOrNote = (needs?: BookingNeeds): JSX.Element => {
  if (needs?.kind === "broken") {
    return <ErrorNote>{t("stock.booking.broken")}</ErrorNote>;
  }
  if (needs && (needs.items.length > 0 || needs.pools.length > 0)) {
    return (
      <>
        {needs.items.length > 0 && renderTable(stockTable, needs.items)}
        {needs.pools.length > 0 && renderTable(poolTable, needs.pools)}
      </>
    );
  }
  return <p>{t("stock.booking.none")}</p>;
};

const bookingSection = (booking: BookingStock): JSX.Element => (
  <StockBookingSection booking={booking} bookingId={booking.bookingId}>
    {stockTableOrNote(booking.needs)}
  </StockBookingSection>
);

export const AttendeeStockPanel = ({
  bookings,
}: {
  bookings: readonly BookingStock[];
}): JSX.Element => (
  <div class="record-sheet-document stock-work">
    <Panel title={t("stock.booking.heading")}>
      {bookings.length === 0
        ? stockTableOrNote()
        : bookings.map(bookingSection)}
    </Panel>
  </div>
);
