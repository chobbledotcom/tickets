import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { list } from "#test/blackbox/admin-api/stock-reservations.ts";
import { createSessionApi, expectApiDeleteOk } from "#test/blackbox/api.ts";
import { addDailyRig, SAT, SUN } from "#test/blackbox/bookings/edit-lines.ts";
import { type App, inProcess } from "#test/blackbox/driver.ts";
import { tableRows } from "#test/blackbox/record-pages.ts";
import { createdId } from "#test/blackbox/seed.ts";
import { formToken, loggedIn } from "#test/blackbox/settings.ts";
import {
  checkOut,
  handoverForm,
  returnUnit,
} from "#test/blackbox/stock/handover.ts";
import {
  HOLD_API,
  holdBody,
  placeHold,
  releaseHold,
} from "#test/blackbox/stock/holds.ts";
import {
  addItem,
  errorOf,
  itemBody,
  itemRefusal,
  LIST,
  link,
  moveItem,
  PATH,
  savedItem,
} from "#test/blackbox/stock/items.ts";
import { statusShown } from "#test/blackbox/stock/locations.ts";
import {
  needRows,
  packingRows,
  RESULTS,
  reserve,
  reserveForm,
  stockBooking,
  unitBooking,
} from "#test/blackbox/stock/reservations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestScannerSession } from "#test-utils/role-sessions.ts";
import { testWithSetting } from "#test-utils/settings.ts";
import { pageRegion, pageText } from "#test-utils/test-browser/parsing.ts";

const friday = "2026-12-18";
const thursday = "2026-12-17T12:00:00Z";

const weekend = async () => {
  const room = await unitBooking();
  const { unit, api } = room;
  const daily = await addDailyRig(api, "Weekend hire");
  await link(api, daily.id, unit, 1);
  const book = (date: string) =>
    createdId(api, "/api/admin/attendees", "attendee", {
      lines: [{ date, durationDays: 1, listingId: daily.id, quantity: 1 }],
      name: `Guest ${date}`,
    });
  const saturday = await book(SAT);
  await reserve(room.app, saturday, unit.sku);
  return { ...room, book, saturday, sku: unit.sku };
};

const noCheckout = async (app: App, id: number) => {
  const { section } = await stockBooking(app, id);
  const actions = Array.from(section.querySelectorAll("button"), pageText);
  expect(actions).toContain("Cancel reservation");
  expect(actions).not.toContain("Check out");
};

const unavailable = async (app: App, id: number, reserved = false) => {
  const { section } = await stockBooking(app, id);
  const panel = pageRegion(section, RESULTS, "Stock choices");
  expect(packingRows(panel)).toEqual([
    {
      actions: reserved
        ? "Not available for checkout today. Cancel reservation"
        : "",
      extra: reserved ? "1" : "",
      free: "0",
      gap: "1",
      location: "B1",
      name: "Tent one",
      needed: "1",
      out: "0",
      reserved: reserved ? "1" : "0",
      sku: "TENT-01",
      status: "Checked out",
    },
  ]);
};

describeWithEnv("custody of a reserved unit", { db: true }, () => {
  it("protects Friday from early checkout and refuses the Friday form on Saturday", async () => {
    using clock = new FakeTime(thursday);
    const { app, book, saturday, sku } = await weekend();
    const first = await book(friday);
    await reserve(app, first, sku);
    await noCheckout(app, saturday);
    const { fields, path } = await handoverForm(app, first, sku);
    clock.tick(2 * 86_400_000);
    const owner = await loggedIn();
    await noCheckout(owner, first);
    const expired = await owner.postRaw(path, {
      ...fields,
      csrfToken: await formToken(owner),
    });
    expect(expired.status).toBe(409);
    expect((await checkOut(owner, saturday, sku)).status).toBe(302);
  });

  it("checks a new hold before handover even when the item revision stays the same", async () => {
    using _clock = new FakeTime(thursday);
    const { api, app, saturday, unit, sku } = await weekend();
    const { fields, path } = await handoverForm(app, saturday, sku);
    const item = savedItem(await api.get(`${PATH}/${unit.id}`));
    const hold = await placeHold(api, item, "Stage crew", friday);
    await noCheckout(app, saturday);
    expect((await app.postRaw(path, fields)).status).toBe(409);
    await releaseHold(api, hold);
    expect((await checkOut(app, saturday, sku)).status).toBe(302);
  });

  it("blocks Friday during an early loan and credits the borrower and the next booking", async () => {
    using _clock = new FakeTime(thursday);
    const { app, book, saturday, sku, unit } = await weekend();
    const earlier = await book(friday);
    const next = await book(SUN);
    expect((await checkOut(app, saturday, sku)).status).toBe(302);
    await unavailable(app, earlier);
    await reserve(app, next, sku);
    for (const id of [saturday, next]) {
      const { section } = await stockBooking(app, id);
      expect(needRows(section)).toEqual([[unit.name, sku, "1", "1", "0"]]);
      expect(packingRows(section)).toMatchObject([
        { out: id === saturday ? "1" : "0", reserved: id === next ? "1" : "0" },
      ]);
    }
    await noCheckout(app, next);
  });

  testWithSetting(
    "blocks new dates at site midnight and keeps Sunday's reservation through a late return",
    { timezone: "America/New_York" },
    async () => {
      using clock = new FakeTime("2026-12-20T04:59:59.999Z");
      const { app, bin, book, saturday, sku } = await weekend();
      const sunday = await book(SUN);
      const monday = await book("2026-12-21");
      expect((await checkOut(app, saturday, sku)).status).toBe(302);
      await reserve(app, sunday, sku);
      const reviewed = await reserveForm(app, monday, sku);
      clock.tick(1);
      await unavailable(app, monday);
      await unavailable(app, sunday, true);
      const stale = await app.postRaw(reviewed.path, reviewed.fields);
      expect(stale.status).toBe(409);
      const returned = await returnUnit(app, saturday, sku, bin.id);
      expect(returned.status).toBe(302);
      expect((await checkOut(app, sunday, sku)).status).toBe(302);
    },
  );

  it("refuses other item commands and keeps the order visible while the unit is out", async () => {
    const { api, app, listing, id, unit } = await unitBooking();
    const { cookie } = await createTestScannerSession();
    const scanner = createSessionApi(inProcess, cookie, await formToken(app));
    await reserve(app, id, unit.sku);
    expect((await checkOut(app, id, unit.sku)).status).toBe(302);
    const path = `${PATH}/${unit.id}`;
    const loan = savedItem(await api.get(path));
    expect(await statusShown(app, LIST, unit.id)).toEqual(["Checked out", []]);
    const inspect = `/api/admin/warehouse/inspect?kind=stock_item&id=${unit.id}`;
    expect((await scanner.get(inspect)).body).toMatchObject({
      allowed_events: [],
    });
    const events = [
      "check_in",
      "report_missing",
      "report_damaged",
      "start_maintenance",
    ] as const;
    for (const event of events) {
      const reply = await moveItem(scanner, unit.id, event, loan.revision);
      expect(errorOf(reply)).toEqual(itemRefusal("has_reservation"));
    }
    const detach = await api.del(`${path}/listings/${listing.id}`, {
      confirm_identifier: "Tent",
    });
    expect(errorOf(detach)).toEqual(itemRefusal("has_reservation"));
    expect(await api.post(HOLD_API, holdBody(loan))).toMatchObject({
      body: { available: 0, code: "hold_unavailable" },
      status: 409,
    });
    const orders = await app.get("/admin/features/warehouse");
    expect(tableRows(orders)).toEqual([["Ali Khan", `#${id}`]]);
    expect((await app.get(`/admin/attendees/${id}`)).html).toContain(unit.sku);
    expect(savedItem(await api.get(path))).toEqual(loan);
  });

  it("rejects checkout of a damaged unit even with the current revision", async () => {
    const { api, app, id, unit } = await unitBooking();
    await reserve(app, id, unit.sku);
    const { path, fields } = await handoverForm(app, id, unit.sku);
    const damage = await moveItem(
      api,
      unit.id,
      "report_damaged",
      Number(fields.itemRevision),
    );
    const itemRevision = String(savedItem(damage).revision);
    await noCheckout(app, id);
    const reply = await app.postRaw(path, { ...fields, itemRevision });
    expect(reply.status).toBe(409);
    expect(savedItem(await api.get(`${PATH}/${unit.id}`)).status).toBe(
      "damaged",
    );
  });

  it("allows direct checkout and deletion after the last return", async () => {
    const room = await unitBooking();
    const { app, api, id, bin } = room;
    const spare = await addItem(
      api,
      itemBody(room, { name: "Spare", sku: "S" }),
    );
    await reserve(app, id, spare.sku);
    await checkOut(app, id, spare.sku);
    expect((await returnUnit(app, id, spare.sku, bin.id)).status).toBe(302);
    const path = `${PATH}/${spare.id}`;
    const returned = savedItem(await api.get(path));
    const move = async (
      event: "check_out" | "check_in" | "retire",
      revision: number,
    ) => savedItem(await moveItem(api, spare.id, event, revision));
    const out = await move("check_out", returned.revision);
    const back = await move("check_in", out.revision);
    expect((await move("retire", back.revision)).status).toBe("retired");
    await expectApiDeleteOk(api, path, spare.name);
    expect((await list(api, id)).reservations).toEqual([]);
  });
});
