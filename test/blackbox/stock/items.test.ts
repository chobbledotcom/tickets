/**
 * Stock items on the admin pages: the owner adds stock to a location, links
 * it to a listing, changes it, and deletes it.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { t } from "#i18n";
import { createApp, type Fields, inProcess } from "#test/blackbox/driver.ts";
import {
  errorOn,
  fieldsetsOf,
  listRows,
  recordFacts,
  recordForms,
} from "#test/blackbox/record-pages.ts";
import {
  activityLog,
  boxText,
  followed,
  sendLoggedOut,
  sendWithWrongToken,
} from "#test/blackbox/settings.ts";
import {
  addItem,
  addRetiredItem,
  changeItem,
  historyOf,
  itemBody,
  LIST,
  listedItems,
  type StockRoom,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import {
  inTurn,
  moveLocation,
  warehouseOwner,
} from "#test/blackbox/stock/locations.ts";
import { addPool, POOLS_LIST } from "#test/blackbox/stock/pools.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { createTestManagerSession } from "#test-utils/session.ts";
import { optionValue } from "#test-utils/test-browser/forms.ts";
import type { PageScope } from "#test-utils/test-browser/page.ts";
import { pageRegion, pageText } from "#test-utils/test-browser/parsing.ts";

const ADD = { action: LIST, field: "sku", page: `${LIST}/new` };

/** The owner sends the add form, the Edit tab, or the delete form. */
const { add, remove, save } = recordForms(LIST);

/** The fields that the owner types for a main item in the bin. */
const typed = ({ bin }: StockRoom, more: Fields = {}): Fields => ({
  locationId: String(bin.id),
  name: "Tent one",
  sku: "tent-01",
  ...more,
});

/* jscpd:ignore-start -- static data, not code */
const FIELDSETS = [
  ["Details", ["sku", "name", "itemKind", "poolId", "description"]],
  ["Where and how many", ["locationId", "trackingMode", "quantity"]],
  ["Weight and size", ["weightG", "lengthMm", "widthMm", "heightMm"]],
];

/** An add that the form refuses: the fields, and the message. The room
 *  already holds the item TENT-01. */
const REFUSED_ADDS: readonly (readonly [Fields, string])[] = [
  [
    { sku: "TENT-01" },
    "Another stock item already has this SKU. Choose a different SKU.",
  ],
  [
    { quantity: "3" },
    "A single item has a quantity of 1. Set the quantity to 1, or count this item as a batch.",
  ],
  [
    { locationId: "999" },
    "That location does not exist. Choose a location from the list.",
  ],
  [{ poolId: "999" }, "That pool does not exist. Choose a pool from the list."],
  [{ poolId: "0" }, "Pool must be 1 or greater"],
  [{ locationId: "" }, "Location is required"],
  [{ quantity: "" }, "Quantity is required"],
  [
    { quantity: "1000001", trackingMode: "bulk" },
    "Quantity must be 1000000 or fewer",
  ],
  [{ sku: "" }, "SKU is required"],
  [{ weightG: "-1" }, "Weight (grams) must be 0 or greater"],
  [{ lengthMm: "1.5" }, "Length (mm) must be a whole number"],
];
/* jscpd:ignore-end */

/** The value and the words of each choice of one list of a page. */
const choicesOf = (page: PageScope, name: string): string[][] => {
  const select = pageRegion(page, `select[name="${name}"]`, `${name} list`);
  return Array.from(select.querySelectorAll("option"), (option) => [
    optionValue(option),
    pageText(option),
  ]);
};

describeWithEnv("stock items", { db: true }, () => {
  describe("the warehouse menu", () => {
    it("opens on the stock, and the empty list says what a stock item is", async () => {
      const app = await warehouseOwner();
      const home = (await app.get("/admin")).html;
      const list = (await app.get(LIST)).html;
      expect(home).toContain(`<a href="${LIST}"`);
      expectIncludesAll(list, [
        t("stock.item.none"),
        t("stock.item.intro"),
        t("nav.warehouse.locations"),
        `href="${POOLS_LIST}"`,
      ]);
    });

    it("the guide explains how to add stock and check it for a booking", async () => {
      const app = await warehouseOwner();
      expectIncludesAll((await app.get("/admin/guide")).html, [
        t("guide.q.warehouse_add_stock"),
        t("guide.q.warehouse_pools"),
        t("guide.q.warehouse_booking_stock"),
        "Open the customer and select <strong>Stock</strong>.",
        t("guide.q.warehouse_booking_availability"),
        "Select <strong>Check availability</strong>",
        "The check does not set stock aside.",
        t("guide.q.warehouse_reservations"),
        "select <strong>Check out</strong> next to its SKU",
        "choose its <strong>Return bin</strong> and select <strong>Return</strong>",
        "select <strong>Cancel reservation</strong> to free the whole quantity",
      ]);
    });
  });

  describe("the owner adds stock", () => {
    it("the form offers each location, and holds its boxes in three fieldsets", async () => {
      const room = await stockRoom();
      const tent = await addItem(room.api, itemBody(room));
      const pages = await inTurn(
        [`${LIST}/new`, `${LIST}/${tent.id}/edit`, `${LIST}/${tent.id}`],
        (page) => room.app.get(page),
      );
      expect(pages.map(fieldsetsOf)).toEqual([FIELDSETS, FIELDSETS, []]);
      expect(choicesOf(pages[0]!, "locationId")).toEqual([
        ["", "Choose a location"],
        [String(room.bin.id), "B1"],
      ]);
      expect(choicesOf(pages[2]!, "listingId")).toEqual([
        ["", "Choose a listing"],
        [String(room.listing.id), "Tent"],
      ]);
      const edit = pages[1]!.html;
      expect(edit).not.toContain(`action="${LIST}/${tent.id}/status"`);
      expect(edit).not.toContain('name="listingId"');
      expect(edit).not.toContain(`>${t("stock.movement.heading")}</h3>`);
    });

    it("a save lands on the page of the new item, and the list shows it", async () => {
      const room = await stockRoom();
      const sent = await add(room.app, typed(room, { weightG: "9000" }));
      await add(room.app, {
        locationId: String(room.bin.id),
        name: "Pegs",
        quantity: "1000000",
        sku: "peg",
        trackingMode: "bulk",
      });
      const [tent] = await listedItems(room.api);
      await room.api.post(`/api/admin/stock-items/${tent!.id}/listings`, {
        listing_id: room.listing.id,
      });
      expect(sent.location).toMatch(
        new RegExp(`^${LIST}/${tent!.id}\\?flash=`),
      );
      expect(await listRows(room.app, LIST)).toEqual([
        [
          "TENT-01",
          "Tent one",
          "B1",
          "Available",
          "1",
          "Main item",
          "No kit",
          "Tent",
        ],
        [
          "PEG",
          "Pegs",
          "B1",
          "Available",
          "1000000",
          "Main item",
          "No kit",
          "—",
        ],
      ]);
      const overview = await room.app.get(`${LIST}/${tent!.id}`);
      const identity = pageRegion(
        overview,
        ".record-sheet-sidebar h2",
        "stock name",
      );
      expect(pageText(identity)).toBe("Tent one");
      expect(recordFacts(overview)).toEqual({
        Location: "B1",
        "On hand": "1",
        Pool: "—",
        SKU: "TENT-01",
        Status: "Available",
        "Total stock": "1",
      });
      const tasks = pageRegion(
        overview,
        ".record-sheet-document",
        "stock tasks",
      );
      expect(
        Array.from(tasks.querySelectorAll(".panel-header h3"), pageText),
      ).toEqual([
        "Holds",
        "Status",
        "Accessories in this kit",
        "Linked listings",
        "History",
      ]);
      expect(overview.html).not.toContain(`action="${LIST}/${tent!.id}/edit"`);
      const { html } = await room.app.get(`${LIST}/${tent!.id}/edit`);
      expect(
        ["sku", "name", "quantity", "weightG", "lengthMm"].map((box) =>
          boxText(html, box),
        ),
      ).toEqual(["TENT-01", "Tent one", "1", "9000", ""]);
      expect(await activityLog(room.app)).toContain(
        "Stock item 'Tent one' created",
      );
    });

    it("each refusal says why, and adds nothing", async () => {
      const room = await stockRoom();
      const tent = await addItem(room.api, itemBody(room));
      const said = await inTurn(REFUSED_ADDS, async ([fields]) =>
        errorOn(
          await followed(
            room.app,
            await add(room.app, typed(room, { sku: "TENT-02", ...fields })),
          ),
        ),
      );
      expect(said).toEqual(REFUSED_ADDS.map(([, message]) => message));
      expect(await listedItems(room.api)).toEqual([tent]);
    });

    it("a wrong token and a visitor who is not logged in both add nothing", async () => {
      const room = await stockRoom();
      const guards = [
        (await sendWithWrongToken(room.app, ADD, "X")).status,
        (await sendLoggedOut(ADD, "X")).headers.get("location"),
        (await listedItems(room.api)).length,
      ];
      expect(guards).toEqual([403, "/admin", 0]);
    });
  });

  describe("the owner changes stock", () => {
    it("adds an item to a pool, links to the pool and saves No pool", async () => {
      const room = await stockRoom();
      const pool = await addPool(room.api, "Bell tents");
      const poolId = String(pool.id);
      const form = await room.app.get(ADD.page);
      expect(choicesOf(form, "poolId")).toEqual([
        ["", "No pool"],
        [poolId, pool.name],
      ]);
      const sent = await room.app.submitPage(
        form,
        LIST,
        typed(room, { poolId }),
      );
      const overview = await followed(room.app, sent);
      const link = pageRegion(
        overview,
        `aside a[href="${POOLS_LIST}/${pool.id}"]`,
        "Pool",
      );
      expect(pageText(link)).toBe(pool.name);
      const [tent] = await listedItems(room.api);
      expect(tent!.pool_id).toBe(pool.id);
      await save(room.app, tent!.id, { name: "Tent A" });
      const changed = { ...tent, name: "Tent A", revision: 2 };
      expect(await listedItems(room.api)).toEqual([changed]);
      await save(room.app, tent!.id, { poolId: "" });
      expect(await listedItems(room.api)).toEqual([
        { ...changed, pool_id: null, revision: 3 },
      ]);
    });

    it("a save writes the new values and logs the change", async () => {
      const room = await stockRoom();
      const tent = await addItem(room.api, itemBody(room));
      const landed = await followed(
        room.app,
        await save(room.app, tent.id, { name: "Tent A", weightG: "8500" }),
      );
      expect(landed.html).toContain("Stock item updated");
      expect(await listedItems(room.api)).toEqual([
        { ...tent, name: "Tent A", revision: 2, weight_g: 8500 },
      ]);
      expect(await activityLog(room.app)).toContain(
        "Stock item 'Tent A' updated",
      );
    });

    it("a save from a page that is out of date says so, keeps what the owner typed, and writes nothing", async () => {
      const room = await stockRoom();
      const tent = await addItem(room.api, itemBody(room));
      await changeItem(room.api, tent.id, { name: "First", revision: 1 });
      const page = await save(room.app, tent.id, {
        name: "Late",
        revision: "1",
      });
      expect([page.status, errorOn(page), boxText(page.html, "name")]).toEqual([
        400,
        "This stock item changed after you opened it. Open it again, then make your changes.",
        "Late",
      ]);
      const retried = await room.app.submitPage(
        page,
        `${LIST}/${tent.id}/edit`,
      );
      expect([retried.status, errorOn(retried)]).toEqual([
        400,
        "This stock item changed after you opened it. Open it again, then make your changes.",
      ]);
      expect((await listedItems(room.api)).map((row) => row.name)).toEqual([
        "First",
      ]);
    });

    it("keeps the old revision when an old edit first fails field validation", async () => {
      const room = await stockRoom();
      const tent = await addItem(room.api, itemBody(room));
      const path = `${LIST}/${tent.id}`;
      const page = await room.app.get(`${path}/edit`);
      await changeItem(room.api, tent.id, { revision: 1, weight_g: 500 });
      const error = await room.app.submitPage(page, `${path}/edit`, {
        lengthMm: "1.5",
      });
      expect(errorOn(error)).toBe("Length (mm) must be a whole number");
      const corrected = await room.app.submitPage(error, `${path}/edit`, {
        lengthMm: "500",
      });
      expect(corrected.status).toBe(400);
      expect(await listedItems(room.api)).toEqual([
        { ...tent, revision: 2, weight_g: 500 },
      ]);
    });

    it("refuses a blank Quantity without changing a batch", async () => {
      const room = await stockRoom();
      const batch = await addItem(
        room.api,
        itemBody(room, {
          quantity: 40,
          tracking_mode: "bulk",
        }),
      );
      const rejected = await save(room.app, batch.id, { quantity: "" });
      expect([rejected.status, errorOn(rejected)]).toEqual([
        400,
        "Quantity is required",
      ]);
      expect(await listedItems(room.api)).toEqual([batch]);
    });

    it("an item cannot move to a location that takes no new stock", async () => {
      const room = await stockRoom();
      const tent = await addItem(room.api, itemBody(room));
      await moveLocation(room.api, room.bin.id, "mark_full", 1);
      const page = await add(
        room.app,
        typed(room, { name: "Tent two", sku: "TENT-02" }),
      );
      expect(errorOn(await followed(room.app, page))).toBe(
        "That location does not take this stock item now. Choose a location that is in use.",
      );
      expect(await listedItems(room.api)).toEqual([tent]);
    });
  });

  describe("the owner deletes stock", () => {
    it("a wrong name deletes nothing, and the right name deletes the item", async () => {
      const room = await stockRoom();
      const tent = await addRetiredItem(room.api, itemBody(room));
      const wrong = await followed(
        room.app,
        await remove(room.app, tent.id, "Tent two"),
      );
      const kept = (await listedItems(room.api)).length;
      const sent = await remove(room.app, tent.id, "Tent one");
      expect([errorOn(wrong), kept, await listedItems(room.api)]).toEqual([
        "Stock item name does not match. Please type the exact stock item name to confirm deletion.",
        1,
        [],
      ]);
      expect(sent.location).toMatch(new RegExp(`^${LIST}\\?flash=`));
    });

    it("the delete page of a listing says that stock is still linked to it", async () => {
      const room = await stockRoom();
      const tent = await addItem(room.api, itemBody(room));
      await room.api.post(`/api/admin/stock-items/${tent.id}/listings`, {
        listing_id: room.listing.id,
      });
      const page = await room.app.get(
        `/admin/listing/${room.listing.id}/delete`,
      );
      expect(page.html).toContain(t("error.listing_has_stock"));
    });
  });

  it("keeps the kit and listing links readable without offering writes in read-only mode", async () => {
    const room = await stockRoom();
    const tent = await addItem(room.api, itemBody(room));
    const pegs = await addItem(
      room.api,
      itemBody(room, { name: "Pegs", sku: "PEG" }),
    );
    const apiItem = `/api/admin/stock-items/${tent.id}`;
    await room.api.post(`${apiItem}/accessories`, {
      accessory_item_id: pegs.id,
    });
    await room.api.post(`${apiItem}/listings`, { listing_id: room.listing.id });
    using _readOnly = withEnv({ READ_ONLY_FROM: "2020-01-01" });
    const path = `${LIST}/${tent.id}`;
    const list = await room.app.get(LIST);
    const nameLink = pageRegion(
      list,
      `tbody a[href="${path}"]`,
      "stock item link",
    );
    expect(pageText(nameLink)).toBe(tent.name);
    const overview = await room.app.get(nameLink.getAttribute("href")!);
    const tasks = pageRegion(
      overview,
      ".record-sheet-document",
      "stock overview",
    );
    expect(
      Array.from(tasks.querySelectorAll("a"), (link) =>
        link.getAttribute("href"),
      ),
    ).toEqual([`${LIST}/${pegs.id}`, `/admin/listing/${room.listing.id}`]);
    expect(tasks.querySelectorAll("form")).toHaveLength(0);
    expect(overview.html).not.toContain(`href="${path}/edit"`);
    expect(await historyOf(room.app, tent.id)).toEqual([["Added", "—", "B1"]]);
    const accessory = await room.app.get(`${LIST}/${pegs.id}`);
    expect(accessory.html).toContain(`href="${path}"`);
    expect(accessory.html).not.toContain(
      `action="${path}/accessories/${pegs.id}/detach"`,
    );
  });

  describe("a manager", () => {
    it("adds and changes stock, but cannot delete it", async () => {
      const room = await stockRoom();
      const tent = await addRetiredItem(room.api, itemBody(room));
      const pool = await addPool(room.api, "Bell tents");
      const manager = createApp(inProcess, await createTestManagerSession());
      const page = `${LIST}/${tent.id}`;
      await save(manager, tent.id, {
        name: "Renamed",
        poolId: String(pool.id),
      });
      await add(manager, typed(room, { name: "Tent two", sku: "TENT-02" }));
      const items = await listedItems(room.api);
      const deletePage = await manager.get(`${page}/delete`);
      expect(items.map((row) => [row.name, row.pool_id])).toEqual([
        ["Renamed", pool.id],
        ["Tent two", null],
      ]);
      expect(deletePage.status).toBe(403);
      const actions = `${page}/actions`;
      const [ownerView, managerView] = await Promise.all([
        room.app.get(actions),
        manager.get(actions),
      ]);
      expect([ownerView.status, managerView.status]).toEqual([200, 200]);
      expect(ownerView.html).toContain(`href="${page}/delete"`);
      expect(managerView.html).not.toContain(`href="${page}/delete"`);
    });
  });
});
