import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { t } from "#i18n";
import { stockPoolApi } from "#shared/admin-api-stock-allocations.ts";
import { addDays } from "#shared/dates.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  checkOut,
  deliverPayment,
  useCardShop,
} from "#test/blackbox/bookings/card-shop.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { listRows, recordForms } from "#test/blackbox/record-pages.ts";
import { addListing } from "#test/blackbox/seed.ts";
import {
  formToken,
  loggedIn,
  READ_ONLY_ENV,
  redirectOf,
} from "#test/blackbox/settings.ts";
import {
  addPool,
  allocations,
  bookingLine,
  FORECAST_API,
  FORECAST_PAGE,
  hire,
  linkItemListing,
  linkPoolListing,
  listedPools,
  POOLS_LIST,
  POOLS_PATH,
  readForecast,
  today,
  wireAnswer,
} from "#test/blackbox/stock/allocations/helpers.ts";
import {
  addBulkItem,
  addItem,
  changeItem,
  itemBody,
  PATH,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { addLocation, openWarehouse } from "#test/blackbox/stock/locations.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { createTestManagerSession } from "#test-utils/session.ts";

describeWithEnv("blackbox > stock pools", { db: true }, () => {
  it("rejects duplicates and protects pools and listings that are still in use", async () => {
    const room = await stockRoom();
    const { api, listing } = room;
    const pool = await addPool(api, "5m Bell Tents");
    const path = `${POOLS_PATH}/${pool.id}`;
    expect(await listedPools(api)).toEqual([pool]);
    expect(await api.get(path)).toEqual({ body: { pool }, status: 200 });
    expect(
      (await api.post(POOLS_PATH, { name: " 5m bell tents " })).status,
    ).toBe(400);
    const name = "Bell Tents 5m";
    expect(await api.put(path, { name })).toEqual({
      body: { pool: { id: pool.id, name } },
      status: 200,
    });
    const invalid = await api.post(PATH, itemBody(room, { pool_id: 999 }));
    expect(invalid.status).toBe(400);
    const tent = await addItem(api, itemBody(room, { pool_id: pool.id }));
    expect(tent.pool_id).toBe(pool.id);
    const remove = () =>
      api.statusOf("DELETE", path, { confirm_identifier: name });
    expect(await remove()).toBe(409);
    const cleared = await changeItem(api, tent.id, {
      pool_id: null,
      revision: tent.revision,
    });
    expect(cleared.status).toBe(200);

    const links = `${path}/listings`;
    const child = `${links}/${listing.id}`;
    const link = {
      listing_id: listing.id,
      pool_id: pool.id,
      quantity_required: 2,
    };
    const schema = stockPoolApi.children.listings.responseSchema;
    const created = await linkPoolListing(api, pool.id, listing.id, 2);
    expect(wireAnswer(created, schema, 201).listing).toEqual(link);
    expect((await linkPoolListing(api, pool.id, listing.id)).status).toBe(409);
    const listed = wireAnswer(
      await api.get(links),
      stockPoolApi.custom.listings.responseSchema,
    );
    expect(listed.listings).toEqual([link]);
    const updated = await api.put(child, { quantity_required: 3 });
    expect(wireAnswer(updated, schema).listing).toEqual({
      ...link,
      quantity_required: 3,
    });
    expect(
      await api.statusOf("DELETE", `/api/admin/listings/${listing.id}`, {
        confirm_identifier: "Tent",
      }),
    ).toBe(400);
    expect(await remove()).toBe(409);
    const detach = (confirm_identifier: string) =>
      api.statusOf("DELETE", child, { confirm_identifier });
    expect(await detach("Wrong")).toBe(400);
    expect(await detach("Tent")).toBe(200);
    expect(await remove()).toBe(200);
    expect(await listedPools(api)).toEqual([]);
  });

  it("shows pool counts and listing links but reserves deletion for the owner", async () => {
    const room = await stockRoom();
    const { api, app, listing } = room;
    // single-assignment-ignore: add submits the record form
    const created = await recordForms(POOLS_LIST).add(app, {
      name: "Stage Mics",
    });
    expect(created.status).toBe(302);
    const pool = requireValue(
      (await listedPools(api))[0],
      "No pool after the save.",
    );
    expect(pool.name).toBe("Stage Mics");
    await addItem(api, itemBody(room, { pool_id: pool.id, sku: "MIC-01" }));
    expect(await listRows(app, POOLS_LIST)).toEqual([
      ["Stage Mics", "1", "1", "0"],
    ]);
    const path = `${POOLS_LIST}/${pool.id}`;
    const overview = await app.get(path);
    expectIncludesAll(overview.html, ["Stage Mics", "MIC-01", "Tent"]);
    const links = `${path}/listings`;
    const attach = await app.submitPage(overview, links, {
      listingId: String(listing.id),
      quantityRequired: "2",
    });
    expect(attach.status).toBe(302);
    const stockPath = `/admin/listing/${listing.id}/stock`;
    const stock = await app.get(stockPath);
    expectIncludesAll(stock.html, ["Stage Mics", "2"]);
    const detach = await app.submitPage(stock, `${links}/${listing.id}/detach`);
    expect(redirectOf(detach)).toContain(stockPath);
    const manager = createApp(inProcess, await createTestManagerSession());
    expect((await manager.get(`${path}/delete`)).status).toBe(403);
  });
});

describeWithEnv("blackbox > stock forecast", { db: true }, () => {
  const cards = useCardShop();

  it("counts pool and item demand once and shows overdue and unavailable items", async () => {
    const room = await hire("Weekend Bell Tent");
    const { api, app, daily } = room;
    const from = today();
    const tomorrow = addDays(from, 1);
    const to = addDays(from, 2);
    const pool = await addPool(api, "Bell Tents");
    const tent = await room.unit("TENT-01", { pool_id: pool.id });
    const second = await room.unit("TENT-02", {
      name: "Tent two",
      pool_id: pool.id,
    });
    const generator = await room.unit("GEN-01", { name: "Generator" });
    const cables = await room.bulk("CBL-01", 4);
    const show = await addListing(api, {
      date: `${tomorrow}T18:00:00.000Z`,
      max_attendees: 10,
      name: "Evening Concert",
    });
    await linkPoolListing(api, pool.id, daily.id);
    await linkItemListing(api, cables.id, daily.id, 2);
    await linkItemListing(api, generator.id, show.id);

    const overdue = await room.book("Overdue Pat", addDays(from, -1));
    await room.checkOut(overdue, tent);
    const alice = await room.book("Alice", tomorrow, {
      durationDays: 2,
      quantity: 2,
    });
    await room.reserve(alice, second);
    await room.itemEvent(second, "start_maintenance");
    const bob = await room.book("Bob", tomorrow);
    await room.order("Concert Crew", show);
    await room.reserve(await room.book("Undated Order", room.listing), cables);

    const range = `?from=${from}&to=${to}`;
    const body = await readForecast(api, range);
    expect(body).toMatchObject({
      alert_count: 3,
      bookings_needing_stock: 3,
      from,
      out_of_service_items: 1,
      shortage_days: 2,
      to,
      undated_active_allocations: 1,
    });
    expect(body.days.map((day) => day.date)).toEqual([from, tomorrow, to]);
    const [first, next, third] = body.days;
    expect(first?.alerts.map((a) => [a.kind, a.sku])).toEqual([
      ["overdue_return", "TENT-01"],
    ]);
    expect(next?.resources).toContainEqual({
      allocated: 0,
      id: pool.id,
      kind: "pool",
      name: "Bell Tents",
      needed: 3,
      out_of_service: 1,
      shortage: 3,
      sku: null,
      spare: 0,
      unassigned: 3,
      usable_supply: 0,
    });
    expect(next?.resources).toContainEqual({
      allocated: 0,
      id: generator.id,
      kind: "item",
      name: "Generator",
      needed: 1,
      out_of_service: 0,
      shortage: 0,
      sku: "GEN-01",
      spare: 0,
      unassigned: 1,
      usable_supply: 1,
    });
    expect(
      third?.resources.find((row) => row.kind === "pool" && row.id === pool.id),
    ).toMatchObject({
      allocated: 0,
      needed: 2,
      out_of_service: 1,
      shortage: 2,
      unassigned: 2,
      usable_supply: 0,
    });
    expect(next?.unassigned_bookings).toContainEqual({
      attendee_id: bob.attendeeId,
      attendee_name: "Bob",
      listing_attendee_id: bob.listingAttendeeId,
      listing_name: "Weekend Bell Tent",
      unassigned_count: 3,
    });
    expect(next?.alerts.map((a) => [a.kind, a.sku])).toEqual([
      ["out_of_service_assigned", "TENT-02"],
    ]);
    const page = await app.get(FORECAST_PAGE + range);
    expect(page.status).toBe(200);
    expectIncludesAll(page.html, [
      "Bell Tents",
      "GEN-01",
      "TENT-02",
      "TENT-01",
      t("stock.forecast.unassigned_item", {
        customer: "Bob",
        listing: "Weekend Bell Tent",
      }),
      t("stock.forecast.undated_note", { count: 1 }),
    ]);
    expect((await readForecast(api)).days).toHaveLength(14);
    {
      using _readOnly = withEnv(READ_ONLY_ENV);
      const readOnlyPage = await app.get(FORECAST_PAGE + range);
      expect(readOnlyPage.status).toBe(200);
      expect(readOnlyPage.html).toContain(`href="${bob.path}"`);
      expect(readOnlyPage.html).toContain(`href="${alice.path}"`);
      expect(readOnlyPage.html).not.toContain('/stock"');
    }
  });

  it("flags a refunded order that still has stock without a specific SKU", async () => {
    const shop = await cards.open();
    const { api, listing, owner } = shop;
    const day = addDays(today(), 3);
    const path = `/api/admin/listings/${listing.id}`;
    expect((await api.put(path, { date: `${day}T12:00:00.000Z` })).status).toBe(
      200,
    );
    expect((await deliverPayment(shop, await checkOut(shop))).status).toBe(200);
    const {
      attendees: [buyer],
    } = wireAnswer(
      await api.get(`${path}/attendees`),
      v.looseObject({
        attendees: v.tuple([
          v.looseObject({ id: v.number(), name: v.string() }),
        ]),
      }),
    );
    await owner.submit("/admin/features/warehouse", { enabled: "true" });
    const bin = await addLocation(api, ["bin", "B1"]);
    const item = await addBulkItem(
      { api, bin },
      { name: "Tent one", quantity: 2, sku: "TENT-01" },
    );
    const preview = await linkItemListing(api, item.id, listing.id);
    expect(preview.status).toBe(409);
    const { confirm_impact } = wireAnswer(
      preview,
      v.looseObject({
        code: v.literal("impact_confirmation_required"),
        confirm_impact: v.string(),
      }),
      409,
    );
    expect(
      (await linkItemListing(api, item.id, listing.id, 1, confirm_impact))
        .status,
    ).toBe(201);
    const order = `/admin/attendees/${buyer.id}`;
    const line = bookingLine(await owner.get(`${order}/stock`));
    await allocations(api).reserve(line, item, 2);
    const progress = t("stock.allocation.requirement_progress", {
      allocated: 2,
      name: `${item.sku} — ${item.name}`,
      required: 2,
    });
    expect((await owner.get(`${order}/stock`)).html).toContain(progress);
    const range = `?from=${day}&to=${day}`;
    const before = await owner.get(FORECAST_PAGE + range);
    expect(before.html).toContain(t("stock.forecast.enough"));
    expect(before.html).not.toContain(t("stock.handover.ready"));
    expect(before.html).not.toContain("forecast-alerts");
    const refund = await owner.submit(`${order}/refund`, {
      confirmIdentifier: buyer.name,
    });
    expect(refund.status).toBe(302);
    const refunded = await owner.get(`${order}/stock`);
    expect(refunded.html).not.toContain(progress);
    expect(refunded.html).not.toContain(t("stock.handover.ready"));
    expect(refunded.html).toContain(t("stock.handover.refunded"));
    const { days } = await readForecast(api, range);
    expect(days[0]?.alerts).toEqual([
      {
        attendee_id: buyer.id,
        attendee_name: buyer.name,
        kind: "refunded_with_stock",
        listing_attendee_id: line.listingAttendeeId,
        sku: null,
        stock_item_id: null,
      },
    ]);
    expect((await owner.get(FORECAST_PAGE + range)).html).toContain(
      t("stock.forecast.alert.refunded_with_stock", { customer: buyer.name }),
    );
  });

  it("shows an empty forecast and rejects invalid ranges", async () => {
    const { api, app } = await openWarehouse();
    const range = "?from=2026-12-20&to=2026-12-22";
    expect((await readForecast(api, range)).alert_count).toBe(0);
    const empty = await app.get(FORECAST_PAGE + range);
    expect(empty.status).toBe(200);
    expect(empty.html).toContain(t("stock.forecast.none"));
    for (const [query, reason] of [
      ["from=not-a-date", "invalid_date"],
      ["to=not-a-date", "invalid_date"],
      ["from=2026-12-20&from=2026-12-21", "invalid_date"],
      ["to=2026-12-20&to=2026-12-21", "invalid_date"],
      ["from=2026-12-25&to=2026-12-20", "range_inverted"],
      ["from=2026-01-01&to=2026-06-01", "range_too_long"],
    ] as const) {
      expect((await api.get(`${FORECAST_API}?${query}`)).status).toBe(400);
      const page = await app.get(`${FORECAST_PAGE}?${query}`);
      expect(page.status).toBe(400);
      expect(page.html).toContain(t(`stock.forecast.error.${reason}`));
    }
  });

  it("hides pools and forecast when the warehouse is off", async () => {
    const app = await loggedIn();
    const manager = createApp(inProcess, await createTestManagerSession());
    expect((await app.get(FORECAST_PAGE)).status).toBe(404);
    expect((await app.get(POOLS_LIST)).status).toBe(404);
    expect((await manager.get(POOLS_LIST)).status).toBe(404);
    expect((await app.get("/admin/")).html).not.toContain(POOLS_LIST);
    const blockedCreate = await manager.postRaw(POOLS_LIST, {
      csrfToken: await formToken(manager, "/admin/groups/new"),
      name: "Sneaky Pool",
    });
    expect(blockedCreate.status).toBe(404);
  });
});
