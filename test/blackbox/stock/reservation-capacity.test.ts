import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { addDailyRig } from "#test/blackbox/bookings/edit-lines.ts";
import { recordPanel, tableRows } from "#test/blackbox/record-pages.ts";
import { addBooking, createdId } from "#test/blackbox/seed.ts";
import { followed } from "#test/blackbox/settings.ts";
import { HOLD_API, holdBody, placeHold } from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  bookTwoDates,
  changeItem,
  errorOf,
  itemRefusal,
  LIST,
  link,
  PATH,
  savedItem,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { addPool } from "#test/blackbox/stock/pools.ts";
import {
  cancelReservation,
  checkLink,
  reserveForm,
  results,
} from "#test/blackbox/stock/reservations.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { pageText } from "#test-utils/test-browser/parsing.ts";

const setup = async () => {
  const room = await stockRoom();
  const { api, app } = room;
  const item = await addBulkItem(room);
  await link(api, room.listing.id, item, 7);
  const daily = await addDailyRig(api, "Concerts");
  const dates = await bookTwoDates(api, daily.id);
  const current = async () => savedItem(await api.get(`${PATH}/${item.id}`));
  const reserve = async (who: number, count: number, label = "") => {
    const { path, fields } = await reserveForm(app, who, item.sku, label);
    const reply = await app.postRaw(path, {
      ...fields,
      quantity: String(count),
    });
    return reply.status;
  };
  expect(await reserve(dates, 4, "2 Jan 27")).toBe(302);
  expect(await reserve(dates, 6, "4 Jan 27")).toBe(302);
  return { ...room, current, daily, dates, item, reserve };
};

describeWithEnv("batch reservation capacity", { db: true }, () => {
  it("reviews and places a hold through disjoint bookings at the lowest free quantity", async () => {
    using _clock = new FakeTime("2027-01-01T12:00:00Z");
    const { api, app, current, item } = await setup();
    const batch = await current();
    await placeHold(api, batch, "Choir", "2027-01-02", 3);
    const path = `${LIST}/${item.id}`;
    const action = `${path}/holds`;
    const lastDay = "2027-01-04";
    const tooMany = holdBody(batch, "Band", lastDay, 6);
    expect(await api.post(HOLD_API, tooMany)).toMatchObject({
      body: {
        available: 5,
        code: "hold_unavailable",
        conflict_day: "2027-01-02",
      },
      status: 409,
    });
    const review = await app.submit(
      path,
      { heldFor: "Band", lastDay, quantity: "5" },
      action,
    );
    expectIncludesAll(pageText(recordPanel(review, "Review hold")), [
      "First day Friday 1 January 2027",
      "Lowest free quantity before 5",
      "Lowest free quantity after 0",
      "First day with the least free stock Saturday 2 January 2027",
    ]);
    const saved = await followed(app, await app.submitPage(review, action));
    expect(pageText(recordPanel(saved, "Holds"))).toContain("Held 8 Free 4");
  });

  it("checks the full span of a dated booking and keeps today's free quantity separate from the undated limit", async () => {
    using _clock = new FakeTime("2027-01-01T12:00:00Z");
    const { api, app, current, daily, item, listing, reserve } = await setup();
    await placeHold(api, await current(), "Band", "2027-01-03", 3);
    const open = await addBooking(api, listing, { name: "No date" });
    const { path } = await checkLink(app, open);
    const panel = await results(app, `${path}&sku=${item.sku}`);
    expect(tableRows(panel)[0]?.slice(4, 7)).toEqual(["12", "3", "9"]);
    const quantity = panel.querySelector('input[name="quantity"]');
    expect(quantity?.getAttribute("max")).toBe("5");
    expect(quantity?.getAttribute("value")).toBe("5");
    expect(await reserve(open, 6)).toBe(409);
    const weekend = await createdId(api, "/api/admin/attendees", "attendee", {
      lines: [
        {
          date: "2027-01-03",
          durationDays: 2,
          listingId: daily.id,
          quantity: 1,
        },
      ],
      name: "Weekend",
    });
    expect(await reserve(weekend, 6)).toBe(409);
    expect(await reserve(weekend, 3)).toBe(302);
    expect(await reserve(open, 2)).toBe(302);
    const page = await app.get(`${LIST}/${item.id}`);
    expect(pageText(recordPanel(page, "Holds"))).toContain("Held 3 Free 7");
    const hold = holdBody(await current(), "Late", "2027-01-04", 1);
    expect(await api.post(HOLD_API, hold)).toMatchObject({
      body: {
        available: 0,
        code: "hold_unavailable",
        conflict_day: "2027-01-03",
      },
      status: 409,
    });
  });

  it("allows a reduction down to the peak but keeps the batch in its pool until all reservations end", async () => {
    using _clock = new FakeTime("2027-01-01T12:00:00Z");
    const { api, app, current, dates, item } = await setup();
    const pool = await addPool(api, "Cables");
    const batch = await current();
    await placeHold(api, batch, "Choir", "2027-01-03", 3);
    const change = async (body: Record<string, unknown>) =>
      changeItem(api, item.id, {
        revision: (await current()).revision,
        ...body,
      });
    for (const edit of [{ quantity: 6 }, { pool_id: pool.id }]) {
      expect(errorOf(await change(edit))).toEqual(
        itemRefusal("has_reservation"),
      );
    }
    expect(savedItem(await change({ quantity: 7 })).quantity).toBe(7);
    for (const label of ["2 Jan 27", "4 Jan 27"]) {
      await cancelReservation(app, dates, item.sku, label);
    }
    expect(savedItem(await change({ pool_id: pool.id })).pool_id).toBe(pool.id);
  });
});
