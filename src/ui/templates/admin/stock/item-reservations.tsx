import type { ItemReservation } from "#db/stock/reservation-orders.ts";
import { t } from "#i18n";
import { defineTable } from "#shared/tables/definition.ts";
import { catalogParagraph } from "#templates/admin/resource-pages.tsx";
import {
  bookingStockPath,
  reservationCustomerColumn,
} from "#templates/admin/stock/booking-link.ts";
import {
  bookingLink,
  reservationDatesColumn,
} from "#templates/admin/stock/customer-reservations.tsx";
import { Panel } from "#templates/components/dashboard.tsx";
import { renderStackedTable } from "#templates/components/table.tsx";
import {
  quantityColumn,
  translatedTableColumn,
} from "#templates/components/translated-table-column.ts";

const reservations = (today: string) => {
  const path = bookingStockPath(today);
  return defineTable<ItemReservation>([
    reservationCustomerColumn,
    translatedTableColumn("terms.ticket", (row) => `#${row.attendeeId}`),
    translatedTableColumn("stock.booking.column", (row) =>
      bookingLink(row, path(row.attendeeId, row.bookingId, row.lastDay)),
    ),
    quantityColumn("stock.item.quantity", (row) => row.quantity),
    reservationDatesColumn,
  ]);
};

export const ItemReservationsPanel = ({
  rows,
  today,
}: {
  rows: readonly ItemReservation[];
  today: string;
}) => (
  <Panel title={t("stock.booking.reservations")}>
    {catalogParagraph("stock.item.reservation")}
    {renderStackedTable(reservations(today), rows)}
  </Panel>
);
