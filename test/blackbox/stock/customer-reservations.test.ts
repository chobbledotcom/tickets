import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { addDailyRig } from "#test/blackbox/bookings/edit-lines.ts";
import {
  type App,
  createApp,
  inProcess,
  type Page,
} from "#test/blackbox/driver.ts";
import {
  expectAbsentAll,
  recordPanel,
  tableRows,
} from "#test/blackbox/record-pages.ts";
import { addBooking } from "#test/blackbox/seed.ts";
import {
  formToken,
  loggedIn,
  READ_ONLY_ENV,
  toggleFeature,
} from "#test/blackbox/settings.ts";
import {
  addBulkItem,
  bookTwoDates,
  LIST,
  link,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import {
  cancelReservation,
  reserve,
  reserveForm,
  stockBooking,
  unitBooking,
} from "#test/blackbox/stock/reservations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { recordQueries } from "#test-utils/record-queries.ts";
import { createTestScannerSession } from "#test-utils/role-sessions.ts";
import {
  createTestAgentSession,
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";
import { pageText } from "#test-utils/test-browser/parsing.ts";

const heading = "Stock reservations";
const tabs = (id: number) => {
  const path = `/admin/attendees/${id}`;
  return [path, `${path}/logistics`] as const;
};

const summary = (page: Page) => {
  const panel = recordPanel(page, heading);
  expect(panel.querySelector("form")).toBeNull();
  expect(pageText(panel)).not.toMatch(/available|ready|free|still needed/i);
  return {
    links: Array.from(panel.querySelectorAll("a"), (a) => [
      pageText(a),
      a.getAttribute("href"),
    ]),
    rows: tableRows(panel),
  };
};

const readTab = async (app: App, path: string, status = 200) => {
  const queries: string[] = [];
  using _recorder = { [Symbol.dispose]: recordQueries(queries) };
  const page = await app.get(path);
  expect(page.status).toBe(status);
  const stock = queries.filter((sql) => /stock_(allocations|items)/.test(sql));
  return { page, stock };
};

describeWithEnv("customer stock reservations", { db: true }, () => {
  it("links each quantity to its own booking even after the last day", async () => {
    using clock = new FakeTime("2027-01-01T12:00:00Z");
    const room = await stockRoom();
    const { api, app } = room;
    const daily = await addDailyRig(api, "Stage");
    const cables = await addBulkItem(room);
    await link(api, daily.id, cables, 2);
    const id = await bookTwoDates(api, daily.id);
    const book = async (date: string) => {
      const { fields, path } = await reserveForm(app, id, cables.sku, date);
      expect((await app.postRaw(path, fields)).status).toBe(302);
      return fields.bookingId;
    };
    const first = await book("2 Jan 27");
    const last = await book("4 Jan 27");
    clock.tick(3 * 86_400_000);
    const owner = await loggedIn();
    const { base, section } = await stockBooking(owner, id, "2 Jan 27");
    expect(section.id).toBe(`stock-booking-${first}`);
    const item = [cables.name, `${LIST}/${cables.id}`];
    const past = `Stage · Booking #${first}`;
    const today = `Stage · Booking #${last}`;
    for (const path of tabs(id)) {
      const { page, stock } = await readTab(owner, path);
      expect(stock).toHaveLength(1);
      expect(stock[0]).toContain("listing_parents");
      expect(summary(page)).toEqual({
        links: [
          item,
          [past, `${base}#${section.id}`],
          item,
          [today, `${base}?booking=${last}`],
        ],
        rows: [
          [cables.name, cables.sku, "4", past, "2 Jan 27 – 3 Jan 27"],
          [cables.name, cables.sku, "6", today, "4 Jan 27"],
        ],
      });
    }
  });

  it("shows a manager the undated reservation, including after a refused save", async () => {
    const { app, id, unit } = await unitBooking();
    await reserve(app, id, unit.sku);
    const manager = createApp(inProcess, await createTestManagerSession());
    const { base, booking } = await stockBooking(manager, id);
    const title = `Tent · Booking #${booking}`;
    const expected = {
      links: [
        [unit.name, `${LIST}/${unit.id}`],
        [title, `${base}?booking=${booking}`],
      ],
      rows: [[unit.name, unit.sku, "1", title, "No date"]],
    };
    const [overview, logistics] = tabs(id);
    expect(summary(await manager.get(logistics))).toEqual(expected);
    const refused = await manager.submit(logistics, { lat: "91", lng: "0" });
    expect(refused.status).toBe(400);
    expect(summary(refused)).toEqual(expected);
    using _readOnly = withEnv(READ_ONLY_ENV);
    expect(summary(await manager.get(overview))).toEqual(expected);
  });

  it("keeps reservations private from editors, agents and scanners", async () => {
    const { app, id, unit } = await unitBooking();
    await reserve(app, id, unit.sku);
    for (const { cookie } of [
      await createTestAgentSession(),
      await createTestEditorSession(),
      await createTestScannerSession(),
    ]) {
      const visitor = createApp(inProcess, cookie);
      for (const path of tabs(id)) {
        const { page, stock } = await readTab(visitor, path, 403);
        expect(stock).toEqual([]);
        expectAbsentAll(page.html, [heading, unit.name, unit.sku]);
      }
    }
  });

  it("omits other customers and cancelled reservations and skips stock when Warehouse is off", async () => {
    const { api, app, id, listing, unit } = await unitBooking();
    const other = await addBooking(api, listing, { name: "Casey" });
    await reserve(app, id, unit.sku);
    const expectHidden = async (customer: number, enabled: boolean) => {
      for (const path of tabs(customer)) {
        const { page, stock } = await readTab(app, path);
        expectAbsentAll(page.html, [heading, unit.name, unit.sku]);
        if (!enabled) expect(stock).toEqual([]);
      }
    };
    await expectHidden(other, true);
    await cancelReservation(app, id, unit.sku);
    await expectHidden(id, true);
    await toggleFeature(app, await formToken(app), "warehouse", false);
    await expectHidden(id, false);
  });
});
