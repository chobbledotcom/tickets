import { assertEquals } from "@std/assert";
import { readBatchPrimary } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { byId, keepAndTake, requiredMapValue } from "#fp";
import { requireValue } from "#shared/required-value.ts";
import { reservationApi } from "#shared/stock/reservation-wire.ts";
import {
  bookingRequest,
  cancelPath,
  conflict,
} from "#test/blackbox/admin-api/stock-reservations.ts";
import { type Api, expectJson } from "#test/blackbox/api.ts";
import type { App } from "#test/blackbox/driver.ts";
import { addBooking } from "#test/blackbox/seed.ts";
import type { StockRoom } from "#test/blackbox/stock/items.ts";
import type { ReservationForm } from "#test/blackbox/stock/reservations.ts";

export type Booking = 1 | 2;
type Order = { attendee_id: number; listing_attendee_id: number };

export const prepareBookings = async (
  { api, listing }: StockRoom,
  itemId: number,
) => {
  const book = async (name: string) => {
    const id = await addBooking(api, listing, { name });
    return bookingRequest(api, id, itemId);
  };
  const orders = { 1: await book("Ada"), 2: await book("Ben") };
  const numbers = new Map([
    [orders[1].listing_attendee_id, 1],
    [orders[2].listing_attendee_id, 2],
  ]);
  return { orders, stored: () => storedReservations(numbers) };
};

/** Cancellation changes the claim revision, not the original item revision. */
export const expectedClaim = (
  booking: Booking,
  quantity: number,
  itemRevision: number,
  cancelled = false,
) => ({
  booking,
  firstDay: null,
  itemRevision,
  lastDay: null,
  quantity,
  revision: cancelled ? 2 : 1,
  status: cancelled ? ("cancelled" as const) : ("reserved" as const),
});

/** The API omits the original item revision, physical status and closed holds. */
const storedReservations = async (numbers: ReadonlyMap<number, number>) => {
  const [items, bookings, rows, holds] = await readBatchPrimary([
    from(tables.stock_items).pick("id", "status", "quantity", "revision"),
    from(tables.listing_attendees).sortedBy("id").pick("id", "quantity"),
    from(tables.stock_allocations)
      .sortedBy("id")
      .pick(
        "id",
        "itemRevision",
        "listingAttendeeId",
        "quantity",
        "revision",
        "status",
        "stockItemId",
        "firstDay",
        "lastDay",
      ),
    from(tables.stock_holds).pick(
      "id",
      "revision",
      "quantity",
      "stockItemId",
      "heldFor",
      "outcome",
      "allocationId",
    ),
  ]);
  assertEquals(
    bookings.map((row) => row.id),
    [...numbers.keys()],
  );
  const stock = byId(items);
  const history = (id: number) =>
    keepAndTake(
      (row: (typeof rows)[number]) => row.stockItemId === id,
      ({ id: _id, stockItemId: _item, listingAttendeeId, ...claim }) => ({
        booking: requiredMapValue(numbers, listingAttendeeId),
        ...claim,
      }),
    )(rows);
  const claim = (item: number, owner?: Order) =>
    requireValue(
      rows.find(
        (row) =>
          row.status === "reserved" &&
          row.stockItemId === item &&
          (!owner || row.listingAttendeeId === owner.listing_attendee_id),
      ),
      "Missing live reservation",
    );
  return { bookings, claim, history, holds, items, rows, stock };
};

export const reserve = async (
  app: App,
  form: ReservationForm,
  quantity: number,
  kit = false,
) => {
  const response = await app.postRaw(form.path, {
    ...form.fields,
    includeKit: kit ? "1" : null,
    quantity: String(quantity),
  });
  if (response.status === 409) return "refused";
  assertEquals(response.status, 302);
  return "written";
};

export const cancel = async (
  api: Api,
  order: Order,
  claim: { id: number; revision: number },
  booking = order.listing_attendee_id,
) => {
  const response = await api.post(cancelPath, {
    attendee_id: order.attendee_id,
    listing_attendee_id: booking,
    reservation_id: claim.id,
    revision: claim.revision,
  });
  if (response.status === 409) {
    conflict(response);
    return "refused";
  }
  const { reservations } = expectJson(
    response,
    200,
    reservationApi.cancelReservation.responseSchema,
  );
  assertEquals(
    reservations.map((row) => row.id),
    [claim.id],
  );
  return "written";
};
