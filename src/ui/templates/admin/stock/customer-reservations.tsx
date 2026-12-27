import type { CustomerReservation } from "#features/admin/attendee-reservation-data.ts";
import { t } from "#i18n";
import type { BookingPeriod } from "#shared/booking-timing.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { bookingDateLabelOrNull } from "#templates/admin/attendee-detail.tsx";
import { reservedItemColumns } from "#templates/admin/stock/booking-columns.ts";
import { Panel } from "#templates/components/dashboard.tsx";
import { renderStackedTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";

export const bookingLink = (
  row: Pick<CustomerReservation, "bookingId" | "listingName">,
  href: string,
) => (
  <a href={href}>
    {t("stock.booking.title", {
      id: String(row.bookingId),
      listing: row.listingName,
    })}
  </a>
);

export const reservationDatesColumn = translatedTableColumn(
  "common.date",
  (row: BookingPeriod) =>
    bookingDateLabelOrNull(row) ?? t("stock.booking.no_date"),
);

const reservationTable = defineTable<CustomerReservation>([
  ...reservedItemColumns,
  translatedTableColumn("stock.booking.column", (row) =>
    bookingLink(row, row.bookingHref),
  ),
  reservationDatesColumn,
]);

export const CustomerReservations = ({
  rows,
}: {
  rows: readonly CustomerReservation[];
}) => {
  if (!rows.length) return null;
  return (
    <div class="stock-work">
      <Panel title={t("stock.booking.reservations")}>
        {renderStackedTable(reservationTable, rows)}
      </Panel>
    </div>
  );
};
