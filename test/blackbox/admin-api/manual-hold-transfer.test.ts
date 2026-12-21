import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { firstOf } from "#shared/required-value.ts";
import {
  bookingRequest,
  cancelPath,
  conflict,
  deskBooking,
  holdRef,
  list,
  path,
  preview,
  reviewed,
  reviewPath,
  saved,
} from "#test/blackbox/admin-api/stock-reservations.ts";
import type { Api } from "#test/blackbox/api.ts";
import { addDailyRig } from "#test/blackbox/bookings/edit-lines.ts";
import { activityLogEntries } from "#test/blackbox/record-pages.ts";
import { createdId } from "#test/blackbox/seed.ts";
import {
  HOLD_API,
  holdBody,
  placeHold,
  releaseHold,
} from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  bookTwoDates,
  PATH,
  savedItem,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { unitBooking } from "#test/blackbox/stock/reservations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withSetting } from "#test-utils/settings.ts";

const live = async (api: Api, item: number) =>
  (await api.get(`${PATH}/${item}/holds`)).body;

const expectUnchanged = async (
  api: Api,
  id: number,
  hold: Awaited<ReturnType<typeof placeHold>>,
) => {
  expect((await list(api, id)).reservations).toEqual([]);
  expect(await live(api, hold.stock_item_id)).toEqual({ holds: [hold] });
};

const unitTransfer = async (lastDay?: string) => {
  const { api, unit, id } = await unitBooking();
  const hold = await placeHold(api, unit, "Ali Khan", lastDay);
  const body = await bookingRequest(api, id, unit.id);
  const request = await reviewed(api, { ...body, hold: holdRef(hold) });
  return { api, body, hold, id, request, unit };
};

describeWithEnv("Warehouse hold transfer API", { db: true }, () => {
  it("keeps the hold if a part runs short and links it to the root even after cancellation", async () => {
    const { api, app, body, id, parent, part } = await deskBooking(2);
    const args = [parent, "Crew", undefined, 2, crypto.randomUUID()] as const;
    const hold = await placeHold(api, ...args);
    const transfer = { ...body, hold: holdRef(hold) };
    const { items, review_key } = await preview(api, transfer);
    expect(items).toEqual([
      { quantity: 2, sku: parent.sku, stock_item_id: parent.id },
      { quantity: 4, sku: part.sku, stock_item_id: part.id },
    ]);
    const save = () => api.post(path, { ...transfer, review_key });
    const blocker = await placeHold(api, part, "Band", undefined, 1);
    expect(conflict(await save())).toEqual([]);
    await expectUnchanged(api, id, hold);
    expect((await releaseHold(api, blocker)).status).toBe(200);

    const rows = saved(await save());
    const { listing_attendee_id } = body;
    const common = { listing_attendee_id, revision: 1, status: "reserved" };
    expect(rows).toMatchObject([
      { ...common, quantity: 2, stock_item_id: parent.id },
      { ...common, quantity: 4, stock_item_id: part.id },
    ]);
    expect(conflict(await save())).toEqual(rows);
    const [root, cable] = firstOf(rows, "No reservation for the desk.");
    const cancel = await api.post(cancelPath, {
      attendee_id: id,
      listing_attendee_id,
      reservation_id: root.id,
      revision: root.revision,
    });
    const cancelled = { ...root, revision: 2, status: "cancelled" };
    expect(cancel).toEqual({
      body: { reservations: [cancelled] },
      status: 200,
    });
    expect(conflict(await save())).toEqual([cancelled, cable]);
    expect(await live(api, parent.id)).toEqual({ holds: [] });
    const transferred = {
      ...hold,
      allocation_id: root.id,
      outcome: "transferred",
      revision: 2,
    };
    expect(await api.post(HOLD_API, holdBody(...args))).toEqual({
      body: { hold: transferred, replayed: true },
      status: 200,
    });
    const log = await activityLogEntries(app);
    const transfers = log.filter((entry) =>
      entry.includes("transferred to booking"),
    );
    expect(transfers).toEqual([
      `Stock item '${parent.name}' hold #${hold.id} transferred to booking #${listing_attendee_id}`,
    ]);
  });

  it("binds a review to one whole live hold, not free stock or another recipient", async () => {
    const { api, body, id, parent, part } = await deskBooking(2);
    const first = await placeHold(api, parent, "Stage", undefined, 2);
    const second = await placeHold(api, parent, "School", undefined, 2);
    const hold = holdRef(second);
    const transfer = { ...body, hold };
    const normal = await reviewed(api, body);
    const selected = await reviewed(api, transfer);
    const other = await reviewed(api, { ...body, hold: holdRef(first) });
    for (const request of [
      { ...normal, hold },
      { ...body, review_key: selected.review_key },
      { ...selected, hold: other.hold },
      { ...selected, include_kit: false },
    ]) {
      expect(conflict(await api.post(path, request))).toEqual([]);
    }
    for (const edit of [
      { quantity: 1 },
      { stock_item_id: part.id },
      { hold: { ...hold, revision: 2 } },
      { hold: { ...hold, id: second.id + 1 } },
    ]) {
      const wrong = { ...transfer, ...edit };
      expect(conflict(await api.post(reviewPath, wrong))).toEqual([]);
      const save = await api.post(path, { ...selected, ...edit });
      expect(conflict(save)).toEqual([]);
    }
    for (const edit of [
      { status: "reserved" },
      { hold: { ...hold, status: "transferred" } },
      { hold: { id: second.id } },
    ]) {
      const wrong = await api.post(reviewPath, { ...transfer, ...edit });
      expect(wrong.status).toBe(400);
      expect((await api.post(path, { ...selected, ...edit })).status).toBe(400);
    }
    expect((await releaseHold(api, second)).status).toBe(200);
    expect(conflict(await api.post(path, selected))).toEqual([]);
    const released = { ...body, hold: { ...hold, revision: 2 } };
    expect(conflict(await api.post(reviewPath, released))).toEqual([]);
    await expectUnchanged(api, id, first);
  });

  it("excludes only the selected hold and counts both a second hold and the last day's order", async () => {
    using _clock = new FakeTime("2027-01-01T12:00:00Z");
    const room = await stockRoom();
    const { api } = room;
    const batch = await addBulkItem(room, { quantity: 5 });
    const { id: listingId } = await addDailyRig(api, "Concerts");
    const id = await bookTwoDates(api, listingId);
    const date = "2027-01-03";
    const later = await createdId(api, "/api/admin/attendees", "attendee", {
      lines: [{ date, durationDays: 1, listingId, quantity: 1 }],
      name: "Last day",
    });
    const order = await bookingRequest(api, later, batch.id, 2);
    const booked = saved(await api.post(path, await reviewed(api, order)));
    expect(booked).toMatchObject([{ first_day: date, quantity: 2 }]);
    const item = savedItem(await api.get(`${PATH}/${batch.id}`));
    const hold = await placeHold(api, item, "Kai", "2027-01-02", 3);
    const body = await bookingRequest(api, id, item.id, 3);
    const transfer = { ...body, hold: holdRef(hold) };
    const request = await reviewed(api, transfer);
    const extra = await placeHold(api, item, "School", date, 1);
    expect(conflict(await api.post(path, request))).toEqual([]);
    expect(conflict(await api.post(reviewPath, transfer))).toEqual([]);
    expect((await releaseHold(api, extra)).status).toBe(200);
    expect(saved(await api.post(path, request))).toMatchObject([
      { first_day: "2027-01-02", last_day: date, quantity: 3 },
    ]);
    expect((await list(api, later)).reservations).toEqual(booked);
  });

  it("gives either release or transfer the hold, never both", async () => {
    const { api, hold, id, request, unit } = await unitTransfer();
    const [release, transfer] = await Promise.all([
      releaseHold(api, hold),
      api.post(path, request),
    ]);
    const { reservations } = await list(api, id);
    expect([
      [200, 409, 0],
      [409, 201, 1],
    ]).toContainEqual([release.status, transfer.status, reservations.length]);
    expect(await live(api, unit.id)).toEqual({ holds: [] });
  });

  it("refuses a hold that expires at site midnight between review and save", async () => {
    using clock = new FakeTime("2027-06-30T22:59:59.999Z");
    await withSetting({ timezone: "Europe/London" }, async () => {
      const { api, body, id, request, unit } = await unitTransfer("2027-06-30");
      clock.tick(1);
      expect(conflict(await api.post(path, request))).toEqual([]);
      expect((await list(api, id)).reservations).toEqual([]);
      expect(await live(api, unit.id)).toEqual({ holds: [] });
      expect((await preview(api, body)).items).toEqual([
        { quantity: 1, sku: unit.sku, stock_item_id: unit.id },
      ]);
    });
  });
});
