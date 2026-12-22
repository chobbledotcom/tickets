import * as v from "valibot";
import { byId, requiredMapValue } from "#fp";
import { reservationApi } from "#shared/stock/reservation-wire.ts";
import type { AnyRow } from "./fake-seed-rows.ts";

const path = "/api/admin/warehouse/reservations";
const dates = { first_day: null, last_day: null };
const reviewKey = btoa("x".repeat(32));

export const fakeReservations = (
  attendees: AnyRow[],
  items: AnyRow[],
  takeId: () => number,
) => {
  const reservations: v.InferOutput<
    typeof reservationApi.reserve.responseSchema
  >["reservations"] = [];
  const route = async (request: Request, pathname: string) => {
    if (pathname !== path && pathname !== `${path}/review`) return null;
    if (request.method === "GET") {
      const id = Number(new URL(request.url).searchParams.get("attendee_id"));
      const { listing_id, quantity } = requiredMapValue(byId(attendees), id);
      const line = {
        attendee_id: id,
        date: "",
        end_at: null,
        listing_attendee_id: id + 100,
        listing_id,
        quantity,
        start_at: null,
      };
      return Response.json({ bookings: [line], reservations });
    }
    const body = await request.json();
    if (pathname === `${path}/review`) {
      const { attendee_id, quantity, stock_item_id } = v.parse(
        reservationApi.reviewReservation.bodySchema,
        body,
      );
      const { listing_id } = requiredMapValue(byId(attendees), attendee_id);
      const { sku } = requiredMapValue(byId(items), stock_item_id);
      return Response.json({
        ...dates,
        booking_quantity: 1,
        items: [{ quantity, sku, stock_item_id }],
        listing_id,
        review_key: reviewKey,
      });
    }
    const {
      checkout,
      listing_attendee_id,
      quantity,
      review_key,
      stock_item_id,
    } = v.parse(reservationApi.reserve.bodySchema, body);
    v.parse(v.literal(reviewKey), review_key);
    const row = {
      ...dates,
      id: takeId(),
      listing_attendee_id,
      quantity,
      revision: 1,
      status: checkout ? ("checked_out" as const) : ("reserved" as const),
      stock_item_id,
    };
    // single-assignment-ignore: the test site retains each reservation
    reservations.push(row);
    return Response.json({ reservations: [row] }, { status: 201 });
  };
  return { reservations, route };
};
