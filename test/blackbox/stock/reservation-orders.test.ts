import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import { FakeTime } from "@std/testing/time";
import { sql, sqlList } from "#db/sql.ts";
import { range } from "#fp";
import { addDailyRig } from "#test/blackbox/bookings/edit-lines.ts";
import { type App, createApp, inProcess } from "#test/blackbox/driver.ts";
import {
  expectAbsentAll,
  recordPanel,
  recordRows,
  tableRows,
} from "#test/blackbox/record-pages.ts";
import { addBooking, addListing } from "#test/blackbox/seed.ts";
import { loggedIn, READ_ONLY_ENV } from "#test/blackbox/settings.ts";
import { placeHold, releaseHold } from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  bookTwoDates,
  LIST,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import {
  cancelReservation,
  reserve,
  reserveForm,
  unitBooking,
} from "#test/blackbox/stock/reservations.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { cloneTestBookings } from "#test-utils/db-helpers/attendee-seeding.ts";
import { withEnv } from "#test-utils/env.ts";
import { runWriteBatch } from "#test-utils/raw-db.ts";
import { measureWarmRequest } from "#test-utils/record-queries.ts";
import { createTestScannerSession } from "#test-utils/role-sessions.ts";
import {
  createTestAgentSession,
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";
import { pageRegion, pageText } from "#test-utils/test-browser/parsing.ts";

const warehouse = "/admin/features/warehouse";
const heading = "Stock reservations";
const stock = (id: number) => `/admin/attendees/${id}/stock`;
const blockedOrders = (app: App) => {
  const read = () => app.get(warehouse);
  return measureWarmRequest(read, read);
};

/** Copy a real undated reservation in one batch for the page boundary. */
const copyReservations = async (id: number, itemId: number) => {
  const orders = await cloneTestBookings(
    id,
    range(1, 26).map((n) => `order-${n}`),
  );
  await runWriteBatch([
    sql`INSERT INTO stock_allocations (stock_item_id, listing_attendee_id,
          item_revision, created, updated_at)
        SELECT reservation.stock_item_id, booking.id,
          reservation.item_revision + ROW_NUMBER() OVER (ORDER BY booking.id DESC),
          reservation.created, reservation.updated_at
        FROM stock_allocations AS reservation CROSS JOIN listing_attendees AS booking
        WHERE reservation.stock_item_id = ${itemId}
          AND booking.attendee_id IN (${sqlList(orders)})`,
    sql`UPDATE stock_items SET revision = revision + ${orders.length} WHERE id = ${itemId}`,
  ]);
  return orders;
};

describeWithEnv("orders with stock reservations", { db: true }, () => {
  it("links each reserved quantity to its booking, even after the last day", async () => {
    using clock = new FakeTime("2027-01-01T12:00:00Z");
    const room = await stockRoom();
    const { app, api } = room;
    const show = await addDailyRig(api, "Stage");
    const id = await bookTwoDates(api, show.id);
    const item = await addBulkItem(room);
    const save = async (date: string, quantity: string) => {
      const { path, fields } = await reserveForm(app, id, item.sku, date);
      const reply = await app.postRaw(path, { ...fields, quantity });
      expect(reply.status).toBe(302);
      return fields.bookingId;
    };
    const first = await save("2 Jan 27", "4");
    const second = await save("4 Jan 27", "1");
    clock.tick(3 * 86_400_000);
    const owner = await loggedIn();
    const panel = recordPanel(await owner.get(`${LIST}/${item.id}`), heading);
    const order = `#${id}`;
    expect(tableRows(panel)).toEqual([
      ["Kai", order, `Stage · Booking #${first}`, "4", "2 Jan 27 – 3 Jan 27"],
      ["Kai", order, `Stage · Booking #${second}`, "1", "4 Jan 27"],
    ]);
    const anchor = `stock-booking-${first}`;
    expect(
      recordRows(panel).map(({ row }) =>
        row.querySelector("a")?.getAttribute("href"),
      ),
    ).toEqual([`${stock(id)}#${anchor}`, `${stock(id)}?booking=${second}`]);
    const past = await owner.get(stock(id));
    expect(past.html).not.toContain("Choose a current booking");
    const target = pageRegion(past, `#${anchor}`, "past booking");
    expect(pageText(target)).toContain("Cancel reservation");
    await cancelReservation(owner, id, item.sku, "4 Jan 27");
    const blocked = await owner.get(warehouse);
    expect(tableRows(blocked)).toEqual([["Kai", order]]);
    expect(pageText(blocked)).toContain("Orders with stock reservations: 1.");
    await cancelReservation(owner, id, item.sku, "2 Jan 27");
    expectAbsentAll((await owner.get(`${LIST}/${item.id}`)).html, [
      heading,
      "Kai",
      "This item is reserved for a booking.",
    ]);
    expect((await owner.get(warehouse)).html).toContain("Save feature");
  });

  it("shows private order details only to staff and keeps the feature page for the owner", async () => {
    const room = await unitBooking();
    const { api, app, id, unit } = room;
    const item = `${LIST}/${unit.id}`;
    await reserve(app, id, unit.sku);
    const manager = createApp(inProcess, await createTestManagerSession());
    const privateWords = ["Ali Khan", stock(id)];
    const denied = async (visitor: App, path: string) => {
      const page = await visitor.get(path);
      expect(page.status).toBe(403);
      expectAbsentAll(page.html, privateWords);
    };
    await denied(manager, warehouse);
    for (const session of [
      createTestAgentSession,
      createTestEditorSession,
      createTestScannerSession,
    ]) {
      await denied(createApp(inProcess, (await session()).cookie), item);
    }
    const spare = await addBulkItem(room);
    expectAbsentAll((await app.get(`${LIST}/${spare.id}`)).html, privateWords);
    expectAbsentAll((await app.get(`${item}/edit`)).html, privateWords);
    expectAbsentAll((await app.get("/admin/features/site")).html, privateWords);
    expectAbsentAll(
      JSON.stringify((await api.get(`/api/admin/stock-items/${unit.id}`)).body),
      privateWords,
    );
    using _readOnly = withEnv(READ_ONLY_ENV);
    const page = await manager.get(item);
    expect(tableRows(recordPanel(page, heading))).toEqual([
      [
        "Ali Khan",
        `#${id}`,
        expect.stringMatching(/^Tent · Booking #\d+$/),
        "1",
        "No date",
      ],
    ]);
    expectAbsentAll(page.html, [
      "buyer@example.com",
      "Cancel reservation",
      "Review hold",
    ]);
    const detail = await app.get(warehouse);
    expectIncludesAll(detail.html, privateWords);
    expectAbsentAll(detail.html, [
      "Save feature",
      "buyer@example.com",
      "More orders:",
    ]);
  });

  it("counts distinct orders but opens only the first 25 names in order number order", async () => {
    const room = await stockRoom();
    const { app, api } = room;
    const idle = await blockedOrders(app);
    const show = await addListing(api, { max_attendees: 50, name: "Lights" });
    const batch = await addBulkItem(room, { quantity: 60 });
    const id = await addBooking(api, show, { name: "Morgan" });
    await reserve(app, id, batch.sku);
    const copies = await copyReservations(id, batch.id);
    const extra = await addBooking(api, show, { name: "Outside sample" });
    await reserve(app, extra, batch.sku);
    const spare = await addBulkItem(room, { sku: "SECOND" });
    await reserve(app, id, spare.sku);
    using decoded = spy(TextDecoder.prototype, "decode");
    const { result, calls } = await blockedOrders(app);
    expect(calls).toBe(idle.calls + 1);
    expectIncludesAll(pageText(result), [
      "Orders with stock reservations: 27.",
      "More orders: 2.",
      "Live holds: 0.",
    ]);
    const shown = [id, ...copies.slice(0, 24)];
    expect(tableRows(result)).toEqual(
      shown.map((order) => ["Morgan", `#${order}`]),
    );
    expect(
      recordRows(result).map(({ row }) =>
        row.querySelector("a")?.getAttribute("href"),
      ),
    ).toEqual(shown.map(stock));
    expectAbsentAll(result.html, ["Outside sample", "Save feature"]);
    expect(decoded.calls.map((call) => call.returned).join("")).not.toContain(
      "Outside sample",
    );
  });

  it("counts only live holds and shows no order links for holds alone", async () => {
    using clock = new FakeTime("2027-01-01T12:00:00Z");
    const room = await stockRoom();
    const { api } = room;
    const item = await addBulkItem(room);
    await placeHold(api, item, "Expired", "2027-01-01", 2);
    const live = await placeHold(
      api,
      item,
      "Private recipient",
      "2027-01-02",
      4,
    );
    clock.tick(86_400_000);
    const owner = await loggedIn();
    const detail = await owner.get(warehouse);
    expectIncludesAll(pageText(detail), [
      "Orders with stock reservations: 0.",
      "Live holds: 1.",
    ]);
    expectAbsentAll(detail.html, [
      "Private recipient",
      "Save feature",
      "More orders:",
    ]);
    expect(tableRows(detail)).toEqual([]);
    expect((await releaseHold(api, live)).status).toBe(200);
    const idle = await owner.get(warehouse);
    expect(idle.html).toContain("Save feature");
    expect(idle.html).not.toContain("Live holds:");
    await owner.submit(warehouse, { enabled: "false" });
    expect((await owner.get(`${LIST}/${item.id}`)).html).not.toContain(heading);
    expect((await owner.get(warehouse)).html).not.toContain("Live holds:");
  });
});
