// effects: pure
import type { WarehouseBlockingOrders } from "#db/stock/reservation-orders.ts";
import { adminPath } from "#shared/admin-surface/index.ts";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";

export const reservationCustomerColumn = translatedTableColumn(
  "terms.attendee",
  (row: WarehouseBlockingOrders["orders"][number]) => row.name,
);

export const stockBookingId = (id: number) => `stock-booking-${id}`;

/** Past bookings still have reservations, but no availability check. */
export const bookingStockPath =
  (today: string) =>
  (attendeeId: number, bookingId: number, lastDay: string | null) => {
    const path = adminPath("attendeeStock", { attendeeId });
    return lastDay !== null && lastDay < today
      ? `${path}#${stockBookingId(bookingId)}`
      : `${path}?booking=${bookingId}`;
  };
