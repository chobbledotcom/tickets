import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { t } from "#i18n";
import { expectApiError } from "#test/blackbox/api.ts";
import { addDailyRig } from "#test/blackbox/bookings/edit-lines.ts";
import type { App, Fields, Page } from "#test/blackbox/driver.ts";
import {
  activityLogEntries,
  expectAbsentAll,
  tableRows,
} from "#test/blackbox/record-pages.ts";
import { addBooking, addListing } from "#test/blackbox/seed.ts";
import { boxText, followTo } from "#test/blackbox/settings.ts";
import {
  addBulkItem,
  addItem,
  attach,
  bookTwoDates,
  itemBody,
  LIST,
  link,
  PATH,
  type StockRoom,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import {
  addPool,
  linkPoolListing,
  POOLS_LIST,
  POOLS_PATH,
  tentInPool,
} from "#test/blackbox/stock/pools.ts";
import {
  cancelReservation,
  needRows,
  packingRows,
  reserve,
  stockBooking,
} from "#test/blackbox/stock/reservations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";
import { pageText } from "#test-utils/test-browser/parsing.ts";

const review = (page: Page, rows: string[][], attendees: number[]) => {
  expect(page.status).toBe(409);
  expectAbsentAll(page.html, ["Private buyer", "buyer@example.com"]);
  const sections = pageRoot(page).querySelectorAll("section[data-booking-id]");
  expect(Array.from(sections, tableRows)).toEqual(attendees.map(() => rows));
  const details = pageRoot(page).querySelectorAll("section[data-booking-id] p");
  expect(Array.from(details, pageText)).toEqual(
    attendees.map((id) => `Customer #${id} · No date · Booked: 1`),
  );
  const token = boxText(page.html, "confirmImpact");
  expect(token).toMatch(/^[a-f0-9]{64}$/);
  return token;
};

const confirm = async (app: App, page: Page, action: string, back: string) => {
  const result = await app.submitPage(page, action);
  expect(result.status).toBe(302);
  expect(result.location?.split("?")[0]).toBe(back);
};

const records = [
  {
    add: addBulkItem,
    apiPath: PATH,
    column: "stock_item_id",
    field: "stockItemId",
    kind: "item",
    page: LIST,
    suffix: "",
  },
  {
    add: ({ api }: StockRoom) => addPool(api, "Lighting"),
    apiPath: POOLS_PATH,
    column: "pool_id",
    field: "poolId",
    kind: "pool",
    page: POOLS_LIST,
    suffix: "/pools",
  },
] as const;

describeWithEnv("the warehouse stock review", { db: true }, () => {
  for (const { kind, add, page, apiPath, suffix, field, column } of records) {
    it(`keeps the source page and quantities for the ${kind} and listing forms`, async () => {
      const room = await stockRoom();
      const { api, app, listing } = room;
      const record = await add(room);
      const address = `${page}/${record.id}`;
      const stock = `/admin/listing/${listing.id}/stock`;
      const path = `${apiPath}/${record.id}/listings`;
      const detach = `${address}/listings/${listing.id}/detach`;
      const id = await addBooking(api, listing, { name: "Private buyer" });
      const resource =
        "sku" in record
          ? ["Stock item", `${record.sku} — ${record.name}`]
          : ["Pool", record.name];
      const sides: { action: string; from: string; fields: Fields }[] = [
        {
          action: `${address}/listings`,
          fields: { listingId: String(listing.id) },
          from: address,
        },
        {
          action: `${stock}${suffix}`,
          fields: { [field]: String(record.id) },
          from: stock,
        },
      ];
      for (const { action, fields, from } of sides) {
        const before = await activityLogEntries(app);
        const added = await app.submit(
          from,
          { ...fields, quantityRequired: "3" },
          action,
        );
        review(added, [[...resource, "0", "3", "0", "0"]], [id]);
        expect(pageText(pageRoot(added))).toContain(
          `Link the ${kind} “${record.name}” to “Tent”. Needed per ticket: 3.`,
        );
        expect((await api.get(path)).body).toEqual({ listings: [] });
        expect(await activityLogEntries(app)).toEqual(before);
        await confirm(app, added, action, from);
        const linked = {
          listings: [
            {
              listing_id: listing.id,
              [column]: record.id,
              quantity_required: 3,
            },
          ],
        };
        expect((await api.get(path)).body).toEqual(linked);
        const removed = await app.submit(from, {}, detach);
        review(removed, [[...resource, "3", "0", "0", "0"]], [id]);
        expect(pageText(pageRoot(removed))).toContain(
          `Detach the ${kind} “${record.name}” from “Tent”.`,
        );
        expect((await api.get(path)).body).toEqual(linked);
        await confirm(app, removed, detach, from);
        expect((await api.get(path)).body).toEqual({ listings: [] });
      }
    });
  }

  it("reviews the assigned parts of a new pool link again after a cancellation", async () => {
    const { room, pool, tent, pegs } = await tentInPool();
    const { api, app, listing } = room;
    await attach(api, tent, pegs, 4);
    const id = await addBooking(api, listing, { name: "Private buyer" });
    await reserve(app, id, tent.sku);
    await reserve(app, id, pegs.sku);
    const from = `${POOLS_LIST}/${pool.id}`;
    const action = `${from}/listings`;
    const fields = { listingId: String(listing.id), quantityRequired: "2" };
    const page = await app.submit(from, fields, action);
    const headers = pageRoot(page).querySelectorAll(
      "section[data-booking-id] thead th",
    );
    expect(Array.from(headers, pageText)).toEqual([
      "Kind",
      "Name",
      "Needed before",
      "Needed after",
      "Assigned before",
      "Assigned after",
    ]);
    const rows = (assigned: string) => [
      ["Stock item", "PEG — Pegs", "0", "4", "0", assigned],
      ["Pool", pool.name, "0", "2", "0", "1"],
    ];
    const token = review(page, rows("1"), [id]);
    await cancelReservation(app, id, pegs.sku);
    const stale = await app.submitPage(page, action);
    expect(review(stale, rows("0"), [id])).not.toBe(token);
    expect(stale.html).toContain(t("stock.impact.changed"));
    const path = `${POOLS_PATH}/${pool.id}/listings`;
    expect((await api.get(path)).body).toEqual({ listings: [] });
    await confirm(app, stale, action, from);
    expect((await api.get(path)).body).toEqual({
      listings: [
        { listing_id: listing.id, pool_id: pool.id, quantity_required: 2 },
      ],
    });
  });

  it("refuses unsafe kit counts both per ticket and for the whole booking", async () => {
    const room = await stockRoom();
    const { api, app } = room;
    const listing = await addListing(api, {
      max_attendees: 2,
      max_quantity: 2,
      name: "Boxes",
    });
    const batch = (sku: string) => addBulkItem(room, { name: sku, sku });
    const root = await batch("BOX");
    const bag = await batch("BAG");
    const pack = await batch("PACK");
    const reel = await batch("REEL");
    const roll = await batch("ROLL");
    const tag = await batch("TAG");
    for (const [parent, child] of [
      [root, bag],
      [bag, pack],
      [pack, reel],
      [reel, roll],
    ] as const) {
      await attach(api, parent, child, 1_000);
    }
    await attach(api, roll, tag, 10);
    await addBooking(api, listing, { name: "Alex", quantity: 2 });
    const path = `${PATH}/${root.id}/listings`;
    const problem = t("stock.impact.overflow");
    const nested = await api.post(path, {
      listing_id: listing.id,
      quantity_required: 1_000,
    });
    expectApiError(nested, 400, problem);
    const from = `${LIST}/${root.id}`;
    const fields = { listingId: String(listing.id), quantityRequired: "500" };
    const scaled = await app.submit(from, fields, `${from}/listings`);
    await followTo(app, scaled, from, problem, "error");
    expect((await api.get(path)).body).toEqual({ listings: [] });
  });

  it("shows that a direct link takes a reserved unit out of its pool", async () => {
    const room = await stockRoom();
    const { api, app, listing } = room;
    const pool = await addPool(api, "Sound");
    const item = await addBulkItem(room, { pool_id: pool.id });
    await linkPoolListing(api, pool.id, listing.id);
    const id = await addBooking(api, listing, { name: "Crew" });
    await reserve(app, id, item.sku);
    const from = `${LIST}/${item.id}`;
    const action = `${from}/listings`;
    const fields = { listingId: String(listing.id), quantityRequired: "3" };
    const page = await app.submit(from, fields, action);
    const rows = [
      ["Stock item", `${item.sku} — ${item.name}`, "0", "3", "0", "1"],
      ["Pool", pool.name, "1", "1", "1", "0"],
    ];
    review(page, rows, [id]);
    await confirm(app, page, action, from);
    const { section } = await stockBooking(app, id);
    expect(needRows(section)).toEqual([
      [item.name, item.sku, "3", "1", "2"],
      [pool.name, "1", "0", "1"],
    ]);
    expect(pageText(section)).toContain(`+ 1 from ${pool.name}`);
    expect(packingRows(section)).toMatchObject([
      {
        actions: expect.stringContaining("Check out Cancel reservation"),
        extra: "",
        reserved: "1",
        sku: item.sku,
      },
    ]);
  });

  it("shows the date range of each booking beside its quantity", async () => {
    const room = await stockRoom();
    const { app, api } = room;
    const listing = await addDailyRig(api, "Stage");
    const id = await bookTwoDates(api, listing.id);
    const item = await addBulkItem(room);
    const from = `${LIST}/${item.id}`;
    const page = await app.submit(
      from,
      { listingId: String(listing.id) },
      `${from}/listings`,
    );
    expect(page.status).toBe(409);
    const details = pageRoot(page).querySelectorAll(
      "section[data-booking-id] p",
    );
    expect(Array.from(details, pageText).toSorted()).toEqual([
      `Customer #${id} · 2 Jan 27 – 3 Jan 27 · Booked: 2`,
      `Customer #${id} · 4 Jan 27 · Booked: 3`,
    ]);
  });

  it("shows the new booking before it accepts the kit and returns to the accessory after removal", async () => {
    const room = await stockRoom();
    const { api, app, listing } = room;
    const kit = await addItem(api, itemBody(room));
    const part = await addBulkItem(room);
    await link(api, listing.id, kit, 1);
    const first = await addBooking(api, listing, { name: "Private buyer" });
    const parent = `${LIST}/${kit.id}`;
    const action = `${parent}/accessories`;
    const path = `${PATH}/${kit.id}/accessories`;
    const initial = await app.submit(
      parent,
      {
        accessoryItemId: String(part.id),
        packedInsideParent: "true",
        quantityRequired: "4",
        requiredInKit: "true",
      },
      action,
    );
    const label = `${part.sku} — ${part.name}`;
    const increase = [["Stock item", label, "0", "4", "0", "0"]];
    expect(initial.html).toContain(t("stock.impact.required"));
    const token = review(initial, increase, [first]);
    const second = await addBooking(api, listing, { name: "Morgan" });
    const stale = await app.submitPage(initial, action);
    expect(pageRoot(stale).querySelector('[role="alert"]')?.textContent).toBe(
      t("stock.impact.changed"),
    );
    expect(pageText(pageRoot(stale))).toContain(
      "Add “XLR Cables” to “Tent one”. Needed per kit: 4.",
    );
    expect(review(stale, increase, [first, second])).not.toBe(token);
    expect((await api.get(path)).body).toMatchObject({ accessories: [] });
    await confirm(app, stale, action, parent);
    expect((await api.get(path)).body).toMatchObject({
      accessories: [
        {
          accessory_item_id: part.id,
          packed_inside_parent: true,
          parent_item_id: kit.id,
          quantity_required: 4,
          required_in_kit: true,
        },
      ],
    });
    const accessory = `${LIST}/${part.id}`;
    const detach = `${action}/${part.id}/detach`;
    const removed = await app.submit(accessory, {}, detach);
    const decrease = [["Stock item", label, "4", "0", "0", "0"]];
    review(removed, decrease, [first, second]);
    expect(pageText(pageRoot(removed))).toContain(
      "Remove “XLR Cables” from the kit “Tent one”.",
    );
    await confirm(app, removed, detach, accessory);
    expect((await api.get(path)).body).toMatchObject({ accessories: [] });
  });
});
