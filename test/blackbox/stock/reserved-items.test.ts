import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { ImpactConflictSchema } from "#shared/stock/impact-wire.ts";
import {
  type Answer,
  createSessionApi,
  expectApiDeleteOk,
  expectJson,
} from "#test/blackbox/api.ts";
import { inProcess } from "#test/blackbox/driver.ts";
import {
  errorOn,
  expectAbsentAll,
  recordPanel,
} from "#test/blackbox/record-pages.ts";
import { addListing } from "#test/blackbox/seed.ts";
import { formToken } from "#test/blackbox/settings.ts";
import { HOLD_API, holdBody, placeHold } from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  changeItem,
  errorOf,
  itemRefusal,
  LIST,
  link,
  moveItem,
  PATH,
  type StockRoom,
  savedItem,
} from "#test/blackbox/stock/items.ts";
import { addLocation } from "#test/blackbox/stock/locations.ts";
import {
  cancelReservation,
  reserve,
  reserveForm,
  unitBooking,
} from "#test/blackbox/stock/reservations.ts";
import { tableRowCount } from "#test-utils/db/migration-test-helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestScannerSession } from "#test-utils/role-sessions.ts";
import { pageText } from "#test-utils/test-browser/parsing.ts";

const setup = async () => {
  const room = await unitBooking();
  const { api, app, id, unit: item } = room;
  const path = `${PATH}/${item.id}`;
  const current = async () => savedItem(await api.get(path));
  const args = [app, id, item.sku] as const;
  return { ...room, args, current, item, page: `${LIST}/${item.id}`, path };
};

const catalogue = async (room: StockRoom & { path: string }) => {
  const { api, listing, path } = room;
  const accessories = `${path}/accessories`;
  const part = await addBulkItem(room);
  const unlink = (confirm_impact?: string) =>
    api.del(`${path}/listings/${listing.id}`, {
      confirm_identifier: "Tent",
      confirm_impact,
    });
  const addPart = (required_in_kit: boolean, confirm_impact?: string) =>
    api.post(accessories, {
      accessory_item_id: part.id,
      confirm_impact,
      required_in_kit,
    });
  return { accessories, addPart, part, unlink };
};

const reviewed = async (write: (token?: string) => Promise<Answer>) => {
  const preview = expectJson(await write(), 409, ImpactConflictSchema);
  return () => write(preview.confirm_impact);
};

const expectProtected = (answer: Answer) =>
  expect(errorOf(answer)).toEqual(itemRefusal("has_reservation"));

describeWithEnv("items reserved for a booking", { db: true }, () => {
  it("keeps the unit through local moves and damage without offering it for checkout", async () => {
    const { api, app, args, current, item, path, page } = await setup();
    const scanner = createSessionApi(
      inProcess,
      (await createTestScannerSession()).cookie,
      await formToken(app),
    );
    await reserve(...args);
    const stale = await moveItem(scanner, item.id, "check_out", item.revision);
    expect(errorOf(stale)).toEqual(itemRefusal("stale"));
    const unit = await current();
    const { revision } = unit;
    const details = await app.get(page);
    expect(details.html).toContain("This item is reserved for a booking.");
    expect(pageText(recordPanel(details, "Stock reservations"))).toContain(
      "Ali Khan",
    );
    expectAbsentAll(details.html, [
      'value="check_out"',
      'value="dispatch_transfer"',
      'value="retire"',
      "Review hold",
    ]);
    expect(pageText(recordPanel(details, "Holds"))).toContain("Free 0");
    const inspect = `/api/admin/warehouse/inspect?kind=stock_item&id=${item.id}`;
    expect((await scanner.get(inspect)).body).toMatchObject({
      allowed_events: ["start_maintenance", "report_damaged", "report_missing"],
    });
    for (const event of ["check_out", "dispatch_transfer", "retire"] as const) {
      const writer = event === "retire" ? api : scanner;
      expectProtected(await moveItem(writer, item.id, event, revision));
    }
    for (const quantity of [0, 1]) {
      const edit = { quantity, revision, tracking_mode: "bulk" };
      expectProtected(await changeItem(api, item.id, edit));
    }
    const removed = await api.del(path, { confirm_identifier: item.name });
    expect(errorOf(removed)).toEqual(itemRefusal("not_retired"));
    expect(await api.post(HOLD_API, holdBody(unit))).toMatchObject({
      body: { available: 0, code: "hold_unavailable" },
      status: 409,
    });
    const bin = await addLocation(api, ["bin", "B2"]);
    const moved = savedItem(
      await scanner.post(`${path}/move`, { location_id: bin.id, revision }),
    );
    expect(moved.location_id).toBe(bin.id);
    const damaged = savedItem(
      await moveItem(scanner, item.id, "report_damaged", moved.revision),
    );
    expect(damaged.status).toBe("damaged");
    expectProtected(await moveItem(api, item.id, "retire", damaged.revision));
    await cancelReservation(...args);
    expect((await current()).status).toBe("damaged");
  });

  it("refuses a hold through the first reserved day and accepts one through the day before", async () => {
    using clock = new FakeTime("2027-01-01T12:00:00Z");
    const { api, app, args, current, item, listing, page, path } =
      await setup();
    const dated = await api.put(`/api/admin/listings/${listing.id}`, {
      date: "2027-01-03T12:00:00Z",
    });
    expect(dated.status).toBe(200);
    const action = `${page}/holds`;
    const fields = { heldFor: "School", lastDay: "2027-01-03" };
    const review = await app.submit(page, fields, action);
    expect(review.status).toBe(200);
    await reserve(...args);
    const old = await app.submitPage(review, action);
    expect([old.status, errorOn(old)]).toEqual([
      409,
      "The item or hold changed. Open the item again.",
    ]);
    const fresh = await app.submit(page, fields, action);
    expect(fresh.status).toBe(409);
    expect(errorOn(fresh)).toContain("Free on Sunday 3 January 2027: 0.");
    const unit = await current();
    const body = holdBody(unit, "Choir", fields.lastDay);
    expect(await api.post(HOLD_API, body)).toMatchObject({
      body: {
        available: 0,
        code: "hold_unavailable",
        conflict_day: fields.lastDay,
      },
      status: 409,
    });
    expect((await api.get(`${path}/holds`)).body).toEqual({ holds: [] });
    const checkout = () => moveItem(api, item.id, "check_out", unit.revision);
    expectProtected(await checkout());
    const early = await placeHold(api, unit, "School", "2027-01-02");
    expect(early.first_day).toBe("2027-01-01");
    clock.tick(3 * 86_400_000);
    expectProtected(await checkout());
    expect((await placeHold(api, unit, "Later")).first_day).toBe("2027-01-04");
  });

  it("keeps the direct link and refuses a new required part even with a previous confirmation", async () => {
    const room = await setup();
    const { api, args, current, item, path } = room;
    const { accessories, addPart, part, unlink } = await catalogue(room);
    const other = await addListing(api, { max_attendees: 2, name: "Other" });
    await link(api, other.id, item, 1);
    const detach = await reviewed(unlink);
    const attach = await reviewed((token) => addPart(true, token));
    await reserve(...args);
    expectProtected(await detach());
    expectProtected(await attach());
    await expectApiDeleteOk(api, `${path}/listings/${other.id}`, "Other");
    expect((await addPart(false)).status).toBe(201);
    const member = `${accessories}/${part.id}`;
    expectProtected(await api.put(member, { required_in_kit: true }));
    expect((await api.get(accessories)).body).toMatchObject({
      accessories: [{ accessory_item_id: part.id, required_in_kit: false }],
    });
    await expectApiDeleteOk(api, member, part.name);
    await cancelReservation(...args);
    expect((await detach()).status).toBe(200);
    expect(await tableRowCount("stock_allocations")).toBe(1);
    const { revision } = await current();
    const retired = await moveItem(api, item.id, "retire", revision);
    expect(savedItem(retired).status).toBe("retired");
    await expectApiDeleteOk(api, path, item.name);
    expect(await tableRowCount("stock_allocations")).toBe(0);
  });

  for (const write of [
    "check_out",
    "dispatch_transfer",
    "bulk",
    "hold",
    "detach",
    "require",
  ] as const) {
    it(`serialises the first reservation against ${write}`, async () => {
      const room = await setup();
      const { api, app, args, item } = room;
      const { revision } = item;
      const compete = async () => {
        switch (write) {
          case "check_out":
          case "dispatch_transfer":
            return () => moveItem(api, item.id, write, revision);
          case "bulk":
            return () =>
              changeItem(api, item.id, { revision, tracking_mode: "bulk" });
          case "hold":
            return () => api.post(HOLD_API, holdBody(item));
          case "detach":
          case "require": {
            const { addPart, unlink } = await catalogue(room);
            return reviewed(
              write === "detach" ? unlink : (token) => addPart(true, token),
            );
          }
        }
      };
      const submit = await compete();
      const form = await reserveForm(...args);
      const [attempt, booking] = await Promise.all([
        submit(),
        app.postRaw(form.path, form.fields),
      ]);
      const success = write === "hold" || write === "require" ? 201 : 200;
      expect([attempt.status, booking.status]).toEqual(
        booking.status === 302 ? [409, 302] : [success, 409],
      );
      expect(await tableRowCount("stock_allocations")).toBe(
        booking.status === 302 ? 1 : 0,
      );
    });
  }
});
