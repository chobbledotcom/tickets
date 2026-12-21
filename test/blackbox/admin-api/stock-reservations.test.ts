import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { reservationApi } from "#shared/stock/reservation-wire.ts";
import {
  type Answer,
  type Api,
  expectApiError,
  expectJson,
} from "#test/blackbox/api.ts";
import { addDailyRig } from "#test/blackbox/bookings/edit-lines.ts";
import { addBooking } from "#test/blackbox/seed.ts";
import { disableBeforeWrite, placeHold } from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  attach,
  bookTwoDates,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { raced } from "#test/blackbox/stock/locations.ts";
import { reserveForm, unitBooking } from "#test/blackbox/stock/reservations.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const path = "/api/admin/warehouse/reservations";
const reviewPath = `${path}/review`;
const cancelPath = `${path}/cancel`;
const refused =
  "We could not change the reservation. Check availability again.";
const list = async (api: Api, attendee: number) =>
  expectJson(
    await api.get(`${path}?attendee_id=${attendee}`),
    200,
    reservationApi.reservations.responseSchema,
  );
const preview = async (api: Api, body: object) =>
  expectJson(
    await api.post(reviewPath, body),
    200,
    reservationApi.reviewReservation.responseSchema,
  );
const saved = (answer: Answer) =>
  expectJson(answer, 201, reservationApi.reserve.responseSchema).reservations;
const conflict = (answer: Answer) => {
  const { error, reservations } = expectJson(
    answer,
    409,
    reservationApi.reserve.conflictSchema,
  );
  expect(error).toBe(refused);
  return reservations;
};

const choice = async () => {
  const room = await unitBooking();
  const { api, id, unit } = room;
  const { bookings } = await list(api, id);
  const body = {
    attendee_id: id,
    include_kit: false,
    listing_attendee_id: bookings[0]!.listing_attendee_id,
    quantity: 1,
    stock_item_id: unit.id,
  };
  const { review_key } = await preview(api, body);
  return { ...room, body, request: { ...body, review_key } };
};

describeWithEnv("Warehouse reservation API", { db: true }, () => {
  it("lists two stays and binds the quantity and parts to the reviewed stay", async () => {
    using _time = new FakeTime("2027-01-01T12:00:00Z");
    const room = await stockRoom();
    const { api } = room;
    const daily = await addDailyRig(api, "Stage");
    const lamp = await addBulkItem(room, {
      name: "Lamps",
      quantity: 4,
      sku: "LIGHT",
    });
    const cable = await addBulkItem(room, { quantity: 5 });
    await attach(api, lamp, cable, 2);
    const id = await bookTwoDates(api, daily.id);
    const { bookings, reservations } = await list(api, id);
    expect(reservations).toEqual([]);
    expect(
      bookings.map((line) => [
        line.attendee_id,
        line.listing_id,
        line.quantity,
      ]),
    ).toEqual([
      [id, daily.id, 2],
      [id, daily.id, 3],
    ]);
    const line = bookings[0]!.listing_attendee_id;
    const other = bookings[1]!.listing_attendee_id;
    const owner = { attendee_id: id, listing_attendee_id: line };
    const body = {
      ...owner,
      include_kit: true,
      quantity: 2,
      stock_item_id: lamp.id,
    };
    const { review_key, ...review } = await preview(api, body);
    const dates = { first_day: "2027-01-02", last_day: "2027-01-03" };
    expect(review).toEqual({
      ...dates,
      booking_quantity: 2,
      items: [
        { quantity: 2, sku: lamp.sku, stock_item_id: lamp.id },
        { quantity: 4, sku: cable.sku, stock_item_id: cable.id },
      ],
      listing_id: daily.id,
    });
    const request = { ...body, review_key };
    for (const edit of [
      { quantity: 1 },
      { include_kit: false },
      { stock_item_id: cable.id },
      { listing_attendee_id: other },
      { attendee_id: id + 1 },
    ]) {
      expect(conflict(await api.post(path, { ...request, ...edit }))).toEqual(
        [],
      );
    }
    expect((await list(api, id)).reservations).toEqual([]);
    const rows = saved(await api.post(path, request));
    const common = {
      ...dates,
      listing_attendee_id: line,
      revision: 1,
      status: "reserved",
    };
    expect(rows).toEqual([
      {
        ...common,
        id: expect.any(Number),
        quantity: 2,
        stock_item_id: lamp.id,
      },
      {
        ...common,
        id: expect.any(Number),
        quantity: 4,
        stock_item_id: cable.id,
      },
    ]);
    expect(conflict(await api.post(path, request))).toEqual(rows);
    const cancel = { ...owner, reservation_id: rows[0]!.id, revision: 1 };
    expect(
      (await api.post(cancelPath, { ...cancel, status: "cancelled" })).status,
    ).toBe(400);
    expect(
      conflict(
        await api.post(cancelPath, { ...cancel, listing_attendee_id: other }),
      ),
    ).toEqual([]);
    expect(
      conflict(await api.post(cancelPath, { ...cancel, revision: 2 })),
    ).toEqual(rows);
    const cancelled = { ...rows[0]!, revision: 2, status: "cancelled" };
    const reply = await api.post(cancelPath, cancel);
    expect(
      expectJson(reply, 200, reservationApi.cancelReservation.responseSchema),
    ).toEqual({ reservations: [cancelled] });
    const current = [cancelled, rows[1]];
    expect(conflict(await api.post(cancelPath, cancel))).toEqual(current);
    expect(conflict(await api.post(path, request))).toEqual(current);
    expect((await list(api, id)).reservations).toEqual(current);
  });

  it("requires one customer, strict JSON and a key from the API, not the form", async () => {
    const { api, app, id, unit, body, request } = await choice();
    const invalid = "attendee_id must be a positive whole number";
    for (const [query, message] of [
      ["", invalid],
      ["attendee_id=0", invalid],
      ["attendee_id=1&attendee_id=1", "attendee_id must appear once"],
      ["attendee_id=1&limit=1", "Only attendee_id is allowed"],
    ] as const) {
      expectApiError(await api.get(`${path}?${query}`), 400, message);
    }
    for (const edit of [
      { status: "reserved" },
      { first_day: null },
      { include_kit: "1" },
      { quantity: 0 },
      { quantity: 1.5 },
      { quantity: 1_000_001 },
      { quantity: "1" },
    ]) {
      expect((await api.post(reviewPath, { ...body, ...edit })).status).toBe(
        400,
      );
      expect((await api.post(path, { ...request, ...edit })).status).toBe(400);
    }
    expect((await api.post(path, body)).status).toBe(400);
    const form = await reserveForm(app, id, unit.sku);
    expect(
      conflict(
        await api.post(path, { ...body, review_key: form.fields.reserveKey }),
      ),
    ).toEqual([]);
    expect(
      conflict(await api.post(path, { ...request, include_kit: true })),
    ).toEqual([]);
    expect((await list(api, id)).reservations).toEqual([]);
    expect(
      await raced([api.post(path, request), api.post(path, request)]),
    ).toEqual([
      [201, null],
      [409, refused],
    ]);
    const current = await list(api, id);
    expect(current.reservations).toMatchObject([
      {
        first_day: null,
        last_day: null,
        status: "reserved",
        stock_item_id: unit.id,
      },
    ]);
    expect(conflict(await api.post(reviewPath, body))).toEqual(
      current.reservations,
    );
    expect(conflict(await api.post(path, request))).toEqual(
      current.reservations,
    );
  });

  it("leaves the whole kit free when a hold takes the last required part", async () => {
    const room = await stockRoom();
    const { api, listing } = room;
    const parent = await addBulkItem(room, { name: "Desk", sku: "DESK" });
    const part = await addBulkItem(room, { quantity: 2 });
    await attach(api, parent, part, 2);
    const id = await addBooking(api, listing, { name: "Crew" });
    const { bookings } = await list(api, id);
    const body = {
      attendee_id: id,
      include_kit: true,
      listing_attendee_id: bookings[0]!.listing_attendee_id,
      quantity: 1,
      stock_item_id: parent.id,
    };
    const { review_key } = await preview(api, body);
    await placeHold(api, part);
    expect(conflict(await api.post(path, { ...body, review_key }))).toEqual([]);
    expect(conflict(await api.post(reviewPath, body))).toEqual([]);
    expect((await list(api, id)).reservations).toEqual([]);
    const single = await preview(api, { ...body, include_kit: false });
    expect(single.items).toEqual([
      { quantity: 1, sku: parent.sku, stock_item_id: parent.id },
    ]);
  });

  it("refuses another customer and an old key after the line quantity changes", async () => {
    const { api, id, listing, body, request } = await choice();
    const limit = await api.put(`/api/admin/listings/${listing.id}`, {
      max_quantity: 3,
    });
    expect(limit.status).toBe(200);
    const other = await addBooking(api, listing, { name: "Other" });
    expect(
      conflict(await api.post(reviewPath, { ...body, attendee_id: other })),
    ).toEqual([]);
    const update = await api.put(`/api/admin/attendees/${id}`, {
      lines: [{ listingId: listing.id, quantity: 2 }],
    });
    expect(update.status).toBe(200);
    expect(conflict(await api.post(path, request))).toEqual([]);
    const fresh = await preview(api, body);
    expect(fresh.booking_quantity).toBe(2);
    expect(
      saved(await api.post(path, { ...body, review_key: fresh.review_key })),
    ).toHaveLength(1);
    expect((await list(api, other)).reservations).toEqual([]);
  });

  it("checks Warehouse under the write lock after review", async () => {
    const { api, request } = await choice();
    using _off = disableBeforeWrite();
    expect((await api.post(path, request)).status).toBe(403);
  });
});
