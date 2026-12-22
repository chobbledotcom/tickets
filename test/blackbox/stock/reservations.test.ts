import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { requireValue } from "#shared/required-value.ts";
import { addDailyRig } from "#test/blackbox/bookings/edit-lines.ts";
import {
  type App,
  createApp,
  type Fields,
  inProcess,
} from "#test/blackbox/driver.ts";
import {
  expectAbsentAll,
  recordRows,
  tableRows,
} from "#test/blackbox/record-pages.ts";
import { addBooking, addListing } from "#test/blackbox/seed.ts";
import {
  followed,
  formToken,
  loggedIn,
  READ_ONLY_ENV,
  toggleFeature,
} from "#test/blackbox/settings.ts";
import { placeHold } from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  addItem,
  attach,
  bookTwoDates,
  changeItem,
  itemBody,
  link,
  listedItems,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { addPool, linkPoolListing } from "#test/blackbox/stock/pools.ts";
import {
  cancelForm,
  cancelReservation,
  checkLink,
  needRows,
  offerRows,
  packingRows,
  type ReservationForm,
  reserve,
  reserveForm,
  results,
  savedStock,
  stockBooking,
  unitBooking,
} from "#test/blackbox/stock/reservations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { createTestScannerSession } from "#test-utils/role-sessions.ts";
import {
  createTestAgentSession,
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";
import { pageRegion, pageText } from "#test-utils/test-browser/parsing.ts";

const free = {
  actions: "",
  extra: "",
  free: "1",
  gap: "1",
  location: "B1",
  name: "Tent one",
  needed: "1",
  out: "0",
  reserved: "0",
  sku: "TENT-01",
  status: "",
};
const reserved = { ...free, free: "0", status: "Reserved" };
const available = { ...free, actions: "Reserve Check out now" };
const assigned = {
  ...free,
  actions: "Check out Cancel reservation",
  free: "",
  gap: "",
  reserved: "1",
};
const needed = ["Tent one", "TENT-01", "1", "0", "1"];

const send = (
  app: App,
  { path, fields }: ReservationForm,
  changes: Fields = {},
) => app.postRaw(path, { ...fields, ...changes });

describeWithEnv("reservations on the Stock tab", { db: true }, () => {
  it("offers every free item but only adds required parts when the owner asks for them", async () => {
    const room = await stockRoom();
    const { api, app, listing } = room;
    const pool = await addPool(api, "Shelters");
    const add = (sku: string, more = {}) =>
      addItem(api, itemBody(room, { name: sku, sku, ...more }));
    const tent = await add("TENT");
    const kit = await add("KIT");
    const part = await add("PART", { item_kind: "accessory" });
    const batch = await addBulkItem(room, { quantity: 1 });
    await add("OTHER");
    await add("POOL", { pool_id: pool.id });
    await linkPoolListing(api, pool.id, listing.id);
    await attach(api, tent, part, 1, false);
    await attach(api, kit, part, 1);
    for (const item of [tent, kit, batch]) await link(api, listing.id, item, 1);
    const id = await addBooking(api, listing, { name: "Kit" });
    const { path } = await checkLink(app, id);
    const all = await results(app, `${path}&all=1`);
    expect(
      recordRows(all).map(({ cells, row }) => [
        cells[1]?.textContent,
        row.querySelector("button")?.textContent,
      ]),
    ).toEqual([
      ["TENT", "Reserve"],
      ["KIT", "Reserve"],
      ["PART", "Reserve"],
      ["CBL-XLR", "Reserve"],
      ["OTHER", "Reserve"],
      ["POOL", "Reserve"],
    ]);
    const quantity = pageRegion(all, 'input[type="number"]', "Batch quantity");
    expect(
      ["name", "min", "max", "value"].map((key) => quantity.getAttribute(key)),
    ).toEqual(["quantity", "1", "1", "1"]);
    expect(quantity.hasAttribute("required")).toBe(true);
    expect(
      all.querySelectorAll('input[name="quantity"][type="hidden"][value="1"]'),
    ).toHaveLength(5);
    expect(all.querySelectorAll('input[name="includeKit"]')).toHaveLength(1);
    const form = await reserveForm(app, id, tent.sku);
    const swap = await send(app, form, { stockItemId: String(kit.id) });
    expect(swap.status).toBe(409);
    await reserve(app, id, "OTHER");
    const spare = await stockBooking(app, id);
    expect(packingRows(spare.section)).toContainEqual(
      expect.objectContaining({
        actions: assigned.actions,
        extra: "1",
        name: "OTHER",
        reserved: "1",
        sku: "OTHER",
      }),
    );
    expect(pageText(spare.section)).toContain(
      "Extra units do not count towards what this booking needs.",
    );
    const available = await results(app, `${path}&sku=KIT`);
    expect(offerRows(available)).toEqual([
      [
        "KIT",
        "KIT",
        "B1",
        "Available",
        "1",
        "0",
        "1",
        "Required parts PART: 1 per item, 1 free. Include required parts (max 1) Reserve Check out now",
      ],
    ]);
    const kitForm = await reserveForm(app, id, kit.sku);
    const { quantity: defaultQuantity, includeKit } = kitForm.fields;
    expect([defaultQuantity, includeKit]).toEqual(["1", undefined]);
    await placeHold(api, part);
    const short = await results(app, `${path}&sku=KIT`);
    expect(pageText(short)).toContain(
      "PART: 1 per item, 0 free. Not enough parts. You can reserve this item on its own.",
    );
    expect(short.querySelector('[name="includeKit"]')).toBeNull();
    await reserve(app, id, kit.sku);
    const { section } = await stockBooking(app, id);
    expect(needRows(section)).toContainEqual(["PART", "PART", "1", "0", "1"]);
    expect(packingRows(section)).toContainEqual(
      expect.objectContaining({
        actions: assigned.actions,
        extra: "",
        name: "KIT",
        reserved: "1",
        sku: "KIT",
      }),
    );
  });

  it("rejects malformed or swapped choices and a new SKU before it reserves the reviewed unit", async () => {
    const { api, app, id, listing, unit } = await unitBooking();
    const other = await addBooking(api, listing, { name: "Sam" });
    const form = await reserveForm(app, id, unit.sku);
    const next = await checkLink(app, other);
    const refused: Fields[] = [
      { action: "release" },
      { action: ["reserve", "reserve"] },
      { bookingId: "0" },
      { stockItemId: "1.5" },
      { quantity: null },
      { quantity: "0" },
      { quantity: "1.5" },
      { quantity: ["1", "1"] },
      { includeKit: "true" },
      { includeKit: ["1", "1"] },
      { reserveKey: "" },
      { reserveKey: "a".repeat(257) },
      { reserveKey: null },
      { revision: "1" },
      { status: "reserved" },
      { view: "booking=1" },
      { view: "all=1&sku=TENT" },
      { view: "sku=ABC&sku=DEF" },
      { view: "after=-1" },
      { view: "form=other" },
      { view: ["all=1", "all=1"] },
    ];
    for (const fields of refused) {
      expect((await send(app, form, fields)).status).toBe(400);
    }
    expect((await send(app, form, { csrfToken: null })).status).toBe(403);
    for (const reserveKey of ["a", "a".repeat(256)]) {
      expect((await send(app, form, { reserveKey })).status).toBe(409);
    }
    expect((await send(app, { ...form, path: next.base })).status).toBe(409);
    expect(
      (
        await send(
          app,
          { ...form, path: next.base },
          { bookingId: next.booking },
        )
      ).status,
    ).toBe(409);
    expect(await listedItems(api)).toEqual([unit]);
    const changed = await changeItem(api, unit.id, {
      revision: unit.revision,
      sku: "REPLACED",
    });
    expect(changed.status).toBe(200);
    const stale = await send(app, form);
    expect(stale.status).toBe(409);
    expect(pageText(stale)).toContain("Check availability again.");
    expect(pageText(stale)).toContain("No stock matches this SKU.");
    expect(needRows(stale)).toContainEqual([
      "Tent one",
      "REPLACED",
      "1",
      "0",
      "1",
    ]);
    await reserve(app, id, "REPLACED");
  });

  it("lets a manager reserve, lets the owner cancel and refuses both old forms even after a new reservation", async () => {
    const { api, app, id, listing, unit } = await unitBooking();
    const manager = createApp(inProcess, await createTestManagerSession());
    const other = await addBooking(api, listing, { name: "Sam" });
    const { base, booking, path } = await checkLink(app, other);
    const first = await reserveForm(manager, id, unit.sku);
    const saved = await savedStock(
      manager,
      await send(manager, first),
      `${first.path}?booking=${first.fields.bookingId}&sku=${unit.sku}`,
      "Stock reserved.",
    );
    expect(packingRows(saved.page)).toEqual([assigned]);
    expect(tableRows(saved.panel)).toEqual([
      ["Tent one", "TENT-01", "B1", "Reserved", "1", "0", "0"],
    ]);
    const unavailable = await results(app, path);
    expect(packingRows(unavailable)).toEqual([reserved]);
    expectAbsentAll(unavailable.outerHTML, ["Ali Khan", "reserveKey"]);
    const cancel = await cancelForm(app, id, unit.sku);
    for (const change of [
      { reservationId: "0" },
      { revision: "-1" },
      { stockItemId: "1" },
      { quantity: "1" },
      { includeKit: "1" },
    ]) {
      expect((await send(app, cancel, change)).status).toBe(400);
    }
    expect((await send(app, { ...cancel, path: base })).status).toBe(409);
    expect((await send(app, cancel, { bookingId: booking })).status).toBe(409);
    expect((await send(app, cancel, { revision: "999" })).status).toBe(409);
    const released = await savedStock(
      app,
      await send(app, cancel),
      `${cancel.path}?booking=${cancel.fields.bookingId}`,
      "Reservation cancelled.",
    );
    expect(needRows(released.page)).toContainEqual(needed);
    expect(pageText(released.page)).not.toContain("Cancel reservation");
    expect((await send(manager, first)).status).toBe(409);
    expect(packingRows(await results(app, path))).toEqual([available]);
    await reserve(app, id, unit.sku);
    expect((await send(app, cancel)).status).toBe(409);
    expect(packingRows(await results(app, path))).toEqual([reserved]);
    await cancelReservation(manager, id, unit.sku);
  });

  it("gives the last unit to just one booking and accepts only one cancellation", async () => {
    const { api, app, id, listing, unit } = await unitBooking();
    const second = await addBooking(api, listing, { name: "Ben" });
    const contenders = [id, second];
    const forms = await Promise.all(
      contenders.map((who) => reserveForm(app, who, unit.sku)),
    );
    const replies = await Promise.all(forms.map((form) => send(app, form)));
    const statuses = replies.map(({ status }) => status);
    expect(statuses.toSorted()).toEqual([302, 409]);
    const winner = requireValue(
      contenders[statuses.indexOf(302)],
      "No reservation",
    );
    const loser = requireValue(
      contenders[statuses.indexOf(409)],
      "No conflict",
    );
    expect(packingRows((await stockBooking(app, winner)).section)).toEqual([
      assigned,
    ]);
    expect(needRows((await stockBooking(app, loser)).section)).toEqual([
      needed,
    ]);
    const cancel = await cancelForm(app, winner, unit.sku);
    const pair = await Promise.all([send(app, cancel), send(app, cancel)]);
    expect(pair.map(({ status }) => status).toSorted()).toEqual([302, 409]);
    await reserve(app, loser, unit.sku);
  });

  it("keeps both commands private and blocks a saved form while Warehouse is off or the site is read-only", async () => {
    const { api, app, id, unit } = await unitBooking();
    const form = await reserveForm(app, id, unit.sku);
    const { path } = await checkLink(app, id);
    const visitors = [
      await createTestAgentSession(),
      await createTestEditorSession(),
      await createTestScannerSession(),
    ];
    const denied = async (command: typeof form) => {
      for (const { cookie } of visitors) {
        const reply = await send(createApp(inProcess, cookie), command);
        expect(reply.status).toBe(403);
        expectAbsentAll(reply.html, [unit.sku, "Ali Khan"]);
      }
      using _readOnly = withEnv(READ_ONLY_ENV);
      const reply = await send(app, command);
      expect(reply.location).toBe("/read-only");
      const html = (await app.get(path)).html;
      expectAbsentAll(html, ['name="reserveKey"', "Cancel reservation"]);
      return html;
    };
    await denied(form);
    expect(await listedItems(api)).toEqual([unit]);
    await reserve(app, id, unit.sku);
    const cancel = await cancelForm(app, id, unit.sku);
    expect(await denied(cancel)).toContain("All stock reserved.");
    await cancelReservation(app, id, unit.sku);
    const fresh = await reserveForm(app, id, unit.sku);
    await toggleFeature(app, await formToken(app), "warehouse", false);
    expect((await send(app, fresh)).status).toBe(404);
  });

  it("keeps a past reservation on its own booking but releases its dates", async () => {
    using clock = new FakeTime("2027-01-01T23:59:59.999Z");
    const room = await stockRoom();
    const { api, app, listing } = room;
    const daily = await addDailyRig(api, "Lights");
    const unit = await addItem(api, itemBody(room));
    for (const event of [daily, listing]) await link(api, event.id, unit, 1);
    const id = await bookTwoDates(api, daily.id);
    const today = "2 Jan 27";
    const tomorrow = "4 Jan 27";
    const open = await addBooking(api, listing, { name: "Open" });
    const { path } = await checkLink(app, open);
    clock.tick(48 * 3_600_000);
    const staff = await loggedIn();
    await reserve(staff, id, unit.sku, today);
    expect(packingRows(await results(staff, path))).toEqual([reserved]);
    const next = await checkLink(staff, id, tomorrow);
    expect(packingRows(await results(staff, next.path))).toEqual([
      { ...free, actions: "Reserve", gap: "3", needed: "3" },
    ]);
    clock.tick(1);
    const owner = await loggedIn();
    const past = await stockBooking(owner, id, today);
    expect(pageText(past.section)).not.toContain("Check availability");
    expect(packingRows(past.section)).toMatchObject([
      {
        actions: "This booking has ended. Cancel reservation",
        extra: "",
        name: unit.name,
        reserved: "1",
        sku: unit.sku,
      },
    ]);
    expect(packingRows(await results(owner, path))).toEqual([available]);
    await reserve(owner, id, unit.sku, tomorrow);
    const cancel = await cancelForm(owner, id, unit.sku, today);
    const page = await followed(owner, await send(owner, cancel));
    const notice = pageRegion(
      page,
      `#${past.section.id} [role="alert"]`,
      "Past booking",
    );
    expect(pageText(notice)).toBe("Reservation cancelled. Tent one × 1.");
    expect(pageText(page)).not.toContain("Choose a current booking");
    expect(packingRows(await results(owner, path))).toEqual([reserved]);
  });

  it("distinguishes free today from free for all dates on a booking with no date", async () => {
    using _clock = new FakeTime("2027-01-01T12:00:00Z");
    const room = await stockRoom();
    const { app, api, listing } = room;
    const show = await addListing(api, {
      date: "2027-01-05T14:00:00Z",
      max_attendees: 5,
      name: "Future show",
    });
    const unit = await addItem(api, itemBody(room));
    for (const event of [show, listing]) await link(api, event.id, unit, 1);
    const open = await addBooking(api, listing, { name: "No date" });
    const dated = await addBooking(api, show, { name: "Show" });
    const form = await reserveForm(app, open, unit.sku);
    await reserve(app, dated, unit.sku);
    const { path } = await checkLink(app, open);
    const today = await results(app, path);
    expect(packingRows(today)).toEqual([
      { ...free, status: "Not free for all dates" },
    ]);
    expect(pageText(today)).toContain("The item must be free for all dates.");
    expect((await send(app, form)).status).toBe(409);
    await cancelReservation(app, dated, unit.sku);
    await reserve(app, open, unit.sku);
    const future = await checkLink(app, dated);
    expect(packingRows(await results(app, future.path))).toEqual([reserved]);
  });
});
