import { expect } from "@std/expect";
import { firstOf } from "#shared/required-value.ts";
import { reservationApi } from "#shared/stock/reservation-wire.ts";
import { type Answer, type Api, expectJson } from "#test/blackbox/api.ts";
import { addBooking } from "#test/blackbox/seed.ts";
import { addBulkItem, attach, stockRoom } from "#test/blackbox/stock/items.ts";

export const path = "/api/admin/warehouse/reservations";
export const reviewPath = `${path}/review`;
export const cancelPath = `${path}/cancel`;
export const refused =
  "We could not change the reservation. Check availability again.";
export const list = async (api: Api, attendee: number) =>
  expectJson(
    await api.get(`${path}?attendee_id=${attendee}`),
    200,
    reservationApi.reservations.responseSchema,
  );
export const preview = async (api: Api, body: object) =>
  expectJson(
    await api.post(reviewPath, body),
    200,
    reservationApi.reviewReservation.responseSchema,
  );
export const reviewed = async <Body extends object>(api: Api, body: Body) => {
  const { review_key } = await preview(api, body);
  return { ...body, review_key };
};
export const holdRef = ({
  id,
  revision,
}: {
  id: number;
  revision: number;
}) => ({
  id,
  revision,
});
export const saved = (answer: Answer) =>
  expectJson(answer, 201, reservationApi.reserve.responseSchema).reservations;
export const conflict = (answer: Answer) => {
  const { error, reservations } = expectJson(
    answer,
    409,
    reservationApi.reserve.conflictSchema,
  );
  expect(error).toBe(refused);
  return reservations;
};

export const bookingRequest = async (
  api: Api,
  attendee_id: number,
  stock_item_id: number,
  quantity = 1,
  include_kit = false,
) => {
  const { bookings } = await list(api, attendee_id);
  const [line] = firstOf(bookings, "The customer has no booking.");
  return {
    attendee_id,
    include_kit,
    listing_attendee_id: line.listing_attendee_id,
    quantity,
    stock_item_id,
  };
};

export const deskBooking = async (quantity = 1) => {
  const room = await stockRoom();
  const { api, app, listing } = room;
  const parent = await addBulkItem(room, { name: "Desk", sku: "DESK" });
  const part = await addBulkItem(room, { quantity: 2 * quantity });
  await attach(api, parent, part, 2);
  const id = await addBooking(api, listing, { name: "Crew" });
  const body = await bookingRequest(api, id, parent.id, quantity, true);
  return { api, app, body, id, parent, part };
};
