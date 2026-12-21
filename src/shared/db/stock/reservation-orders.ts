import { attendeeNames } from "#db/attendees/queries.ts";
import { attendeesWithIds } from "#db/attendees/reads.ts";
import {
  type PagePart,
  primaryPageRows,
  projectPart,
} from "#db/fill-together.ts";
import { readBatchPrimary } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import type { CountRow } from "#db/select/shape.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import type { BookingStock } from "#db/stock/booking-stock.ts";
import { liveHoldRows } from "#db/stock/hold-reads.ts";
import { allocationOwners, reserved } from "#db/stock/reservations.ts";
import { requiredMapValue, uniqueBy } from "#fp";
import type { BookingPeriod } from "#shared/booking-timing.ts";
import { requireValue } from "#shared/required-value.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { todayDateInTz } from "#shared/timezone.ts";

const ORDER_LIMIT = 25;

type ReservationOrder = { attendeeId: number; name: string };
export type ItemReservation = ReservationOrder &
  BookingPeriod &
  Pick<BookingStock, "bookingId" | "listingName"> &
  Pick<DecodedRowOf<"stock_allocations">, "lastDay" | "quantity">;

/** Open each order once, even if the same item has several reservations. */
const namedOrders = async <
  Row extends Pick<DecodedRowOf<"attendees">, "id" | "piiBlob">,
>(
  rows: Row[],
) => {
  if (!rows.length) return [];
  const contacts = uniqueBy((row: Row) => row.id)(rows);
  const names = await attendeeNames(contacts, await requireRequestPrivateKey());
  return rows.map(({ id, piiBlob: _sealed, ...row }) => ({
    ...row,
    attendeeId: id,
    name: requiredMapValue(names, id),
  }));
};

/** A past reservation still blocks a change to the item until cancellation. */
export const itemReservationPart = (
  stockItemId: number,
): PagePart<ItemReservation[]> => {
  const claims = from(tables.stock_allocations, allocationOwners).where({
    ...reserved,
    stockItemId,
  });
  const rows = claims.sortedBy("id").select((claim) => ({
    bookingId: claim.listingAttendeeId,
    date: claim.listingAttendee.listing.date,
    endAt: claim.listingAttendee.endAt,
    id: claim.listingAttendee.attendeeId,
    lastDay: claim.lastDay,
    listingName: claim.listingAttendee.listing.name,
    piiBlob: claim.listingAttendee.attendee.piiBlob,
    quantity: claim.quantity,
    startAt: claim.listingAttendee.startAt,
  }));
  return projectPart(primaryPageRows(rows), namedOrders);
};

export type WarehouseBlockingOrders = {
  holdCount: number;
  orders: readonly ReservationOrder[];
  total: number;
};

const countOf = (rows: CountRow[]) =>
  Number(requireValue(rows[0], "Missing Warehouse count").count);

/** Count orders, not bookings or units. Only the first page needs names. */
export const warehouseBlockingOrders =
  async (): Promise<WarehouseBlockingOrders> => {
    const claims = from(tables.stock_allocations, { listingAttendee: {} });
    const ids = claims
      .where(reserved)
      .values((row) => row.listingAttendee.attendeeId);
    const orders = attendeesWithIds(ids);
    const sample = orders.sortedBy("id").limit(ORDER_LIMIT);
    const today = todayDateInTz(settingsRead.timezone);
    const [contacts, totals, holds] = await readBatchPrimary([
      sample.pick("id", "piiBlob"),
      orders.count(),
      liveHoldRows(today).count(),
    ]);
    return {
      holdCount: countOf(holds),
      orders: await namedOrders(contacts),
      total: countOf(totals),
    };
  };
