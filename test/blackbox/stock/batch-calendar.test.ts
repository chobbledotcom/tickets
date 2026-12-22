import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { SAT, SUN } from "#test/blackbox/bookings/edit-lines.ts";
import { addBooking, addListing } from "#test/blackbox/seed.ts";
import {
  checkOut,
  directCheckout,
  returnUnit,
} from "#test/blackbox/stock/handover.ts";
import {
  HOLD_API,
  holdBody,
  placeHold,
  releaseHold,
} from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  addItem,
  attach,
  changeItem,
  errorOf,
  itemBody,
  itemRefusal,
  PATH,
  savedItem,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import {
  reserveForm,
  stockBooking,
} from "#test/blackbox/stock/reservations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { testWithSetting } from "#test-utils/settings.ts";
import { pageText } from "#test-utils/test-browser/parsing.ts";

const cables = async () => {
  const room = await stockRoom();
  const { api, app } = room;
  const { id, sku } = await addBulkItem(room, { quantity: 5 });
  const current = async () => savedItem(await api.get(`${PATH}/${id}`));
  const book = async (date: string) => {
    const show = await addListing(api, {
      date: `${date}T12:00:00Z`,
      max_attendees: 5,
      name: `Concert ${date}`,
    });
    return addBooking(api, show, { name: `Customer ${date}` });
  };
  const reserve = async (attendee: number, quantity: number) => {
    const form = await reserveForm(app, attendee, sku);
    return app.postRaw(form.path, {
      ...form.fields,
      quantity: String(quantity),
    });
  };
  const expectFull = async (through: string, day: string) => {
    const hold = holdBody(await current(), "Band", through, 1);
    expect(await api.post(HOLD_API, hold)).toMatchObject({
      body: { available: 0, code: "hold_unavailable", conflict_day: day },
      status: 409,
    });
    const edit = { quantity: 4, revision: hold.revision };
    expect(errorOf(await changeItem(api, id, edit))).toEqual(
      itemRefusal("has_reservation"),
    );
    expect((await app.get("/admin/schema")).html).toContain(
      "All stored records fit the system rules.",
    );
  };
  return { ...room, book, current, expectFull, reserve, sku };
};

describeWithEnv("Batch custody", { db: true }, () => {
  it("does not hand out a kit early when one of its cables is still on hold", async () => {
    using _clock = new FakeTime("2026-12-17T12:00:00Z");
    const room = await cables();
    const { api, app, bin, book, current } = room;
    const unit = await addItem(api, itemBody(room));
    await attach(api, unit, await current(), 3);
    const hold = await placeHold(api, await current(), "Band", "2026-12-18", 3);
    const order = await book(SAT);
    const send = () => directCheckout(app, order, unit.sku, 1, true);
    expect((await send()).status).toBe(409);
    expect((await releaseHold(api, hold)).status).toBe(200);
    expect((await send()).status).toBe(302);
    const { section } = await stockBooking(app, order);
    expect(pageText(section)).toContain("Checked out B1 Return");
    expect((await returnUnit(app, order, unit.sku, bin.id)).status).toBe(302);
  });

  it("counts an early loan once from today through its last day", async () => {
    using _clock = new FakeTime("2026-12-17T12:00:00Z");
    const { api, app, book, current, expectFull, reserve, sku } =
      await cables();
    const friday = await book("2026-12-18");
    const saturday = await book(SAT);
    expect((await reserve(saturday, 3)).status).toBe(302);
    const hold = await placeHold(api, await current(), "Crew", "2026-12-18", 2);
    expect((await checkOut(app, saturday, sku)).status).toBe(302);
    await expectFull(SAT, "2026-12-17");
    expect((await releaseHold(api, hold)).status).toBe(200);
    expect((await reserve(friday, 3)).status).toBe(409);
    expect((await reserve(friday, 2)).status).toBe(302);
    expect((await checkOut(app, friday, sku)).status).toBe(302);
    expect((await reserve(await book(SUN), 5)).status).toBe(302);
  });

  testWithSetting(
    "keeps the next booking when a batch becomes overdue at site midnight",
    { timezone: "America/New_York" },
    async () => {
      using clock = new FakeTime("2026-12-20T04:59:59.999Z");
      const { app, bin, book, expectFull, reserve, sku } = await cables();
      const saturday = await book(SAT);
      const sunday = await book(SUN);
      const monday = await book("2026-12-21");
      expect((await directCheckout(app, saturday, sku, 3)).status).toBe(302);
      expect((await reserve(sunday, 4)).status).toBe(302);
      clock.tick(1);
      await expectFull(SUN, SUN);
      const { section } = await stockBooking(app, sunday);
      expect(pageText(section)).toContain("Cancel reservation");
      expect(pageText(section)).not.toContain("Check out");
      expect((await reserve(monday, 3)).status).toBe(409);
      expect((await reserve(monday, 2)).status).toBe(302);
      const back = await returnUnit(app, saturday, sku, bin.id);
      expect(back.status).toBe(302);
      expect((await checkOut(app, sunday, sku)).status).toBe(302);
    },
  );
});
