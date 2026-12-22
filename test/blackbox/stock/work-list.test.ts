import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { requireValue } from "#shared/required-value.ts";
import type { App } from "#test/blackbox/driver.ts";
import { tableRows } from "#test/blackbox/record-pages.ts";
import { addBooking } from "#test/blackbox/seed.ts";
import {
  addBulkItem,
  addItem,
  addRetiredItem,
  itemBody,
  link,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { inTurn } from "#test/blackbox/stock/locations.ts";
import { addPool, linkPoolListing } from "#test/blackbox/stock/pools.ts";
import {
  checkLink,
  detailRows,
  offerRows,
  pressStock,
  RESULTS,
  reserve,
  results,
  skus,
  stockBooking,
} from "#test/blackbox/stock/reservations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  findLinkByText,
  pageRegion,
  pageText,
} from "#test-utils/test-browser/parsing.ts";
import {
  selectedEntries,
  selectForm,
} from "#test-utils/test-browser/pressing.ts";

const search = (app: App, panel: Element, sku: string) => {
  const form = selectForm(panel, "Search", ["sku"]);
  expect(form.method).toBe("get");
  const query = selectedEntries(form).map(([key, value]) => [
    key,
    key === "sku" ? sku : value,
  ]);
  return results(app, `${form.action}?${new URLSearchParams(query)}`);
};

const quantity = (panel: Element) =>
  pageRegion(
    panel,
    'input[type="number"][name="quantity"]',
    "Batch quantity",
  ).getAttribute("value");

const complete = (panel: Element, address: string) => {
  expect(offerRows(panel)).toEqual([]);
  expect(pageText(panel)).toContain("All stock reserved.");
  expect(findLinkByText(panel, "Browse all stock")?.href).toBe(
    `${address}&all=1`,
  );
};

describeWithEnv("items still needed on Stock", { db: true }, () => {
  it("pages both lists by item id and finds an exact SKU outside the first page and the booking", async () => {
    const room = await stockRoom();
    const { api, app, listing } = room;
    const pool = await addPool(api, "Stage lights");
    const packed = await addItem(api, itemBody(room, { sku: "PACKED" }));
    await link(api, listing.id, packed, 1);
    const numbers = Array.from({ length: 21 }, (_, i) => 31 - i);
    const items = await inTurn(numbers, (n) =>
      addItem(
        api,
        itemBody(room, { name: `Light ${n}`, pool_id: pool.id, sku: `L-${n}` }),
      ),
    );
    const extra = await addRetiredItem(api, itemBody(room));
    await linkPoolListing(api, pool.id, listing.id, 2);
    const id = await addBooking(api, listing, { name: "Stage crew" });
    await reserve(app, id, packed.sku);
    const { path } = await checkLink(app, id);
    const all = `${path}&all=1`;
    for (const address of [path, all]) {
      const ordered = address === all ? [packed, ...items, extra] : items;
      const first = ordered.slice(0, 20).map((item) => item.sku);
      const last = requireValue(ordered[19], "Missing page boundary");
      const panel = await results(app, address);
      expect(skus(panel)).toEqual(first);
      const next = `${address}&after=${last.id}`;
      expect(findLinkByText(panel, "Next page")?.href).toBe(next);
      const tail = await results(app, next);
      const remaining = ordered.slice(20).map((item) => item.sku);
      expect(skus(tail)).toEqual(remaining);
      expect(findLinkByText(tail, "Next page")).toBeNull();
      expect(findLinkByText(tail, "First page")?.href).toBe(address);
      const saved = await pressStock(app, tail, "L-11", "Reserve", next);
      expect(skus(saved.panel)).toEqual(remaining);
      const cancelled = await pressStock(
        app,
        saved.page,
        "L-11",
        "Cancel reservation",
        next,
      );
      expect(skus(cancelled.panel)).toEqual(remaining);
      const reload = await results(app, `${next}&form=stock-result`);
      expect(reload.querySelector("[role=alert]")).toBeNull();
      expect(skus(reload)).toEqual(remaining);
      if (address === all) continue;
      expect(findLinkByText(panel, "Browse all stock")?.href).toBe(all);
      const match = await search(app, panel, "  tEnT-01  ");
      expect(tableRows(match)).toEqual([
        ["Tent one", "TENT-01", "B1", "Retired", "1", "0", "0"],
      ]);
      expect(findLinkByText(match, "Clear search")?.href).toBe(all);
      expect(findLinkByText(match, "Show needed items")?.href).toBe(path);
      const partial = await search(app, match, "TENT-0");
      expect(pageText(partial)).toContain("No stock matches this SKU.");
      expect(skus(partial)).toEqual([]);
      const blank = await search(app, tail, "  ");
      expect(skus(blank)).toEqual(["PACKED", ...first.slice(0, 19)]);
      expect(findLinkByText(blank, "Next page")?.href).toBe(
        `${all}&after=${items[18]?.id}`,
      );
    }
  });

  it("reserves two rows from Stock in two clicks and restores the cancelled row", async () => {
    const room = await stockRoom();
    const { api, app, listing } = room;
    const batch = await addBulkItem(room);
    const tent = await addItem(api, itemBody(room));
    await link(api, listing.id, batch, 3);
    await link(api, listing.id, tent, 1);
    const id = await addBooking(api, listing, { name: "Jo" });
    const { base, booking, section } = await stockBooking(app, id);
    const address = `${base}?booking=${booking}`;
    const start = pageRegion(section, RESULTS, "Available today");
    expect(findLinkByText(section, "Check availability")).toBeNull();
    expect(findLinkByText(section, "Hide availability")).toBeNull();
    expect(Array.from(start.querySelectorAll("th"), pageText)).toEqual([
      "Stock item",
      "SKU",
      "Location",
      "Status",
      "Still needed",
      "Free",
      "Actions",
    ]);
    const cables = [
      batch.name,
      batch.sku,
      "B1",
      "Available",
      "3",
      "12",
      "Quantity (max 12) Reserve Check out now",
    ];
    const unit = [
      tent.name,
      tent.sku,
      "B1",
      "Available",
      "1",
      "1",
      "Reserve Check out now",
    ];
    expect(offerRows(start)).toEqual([cables, unit]);
    expect(quantity(start)).toBe("3");
    const first = await pressStock(app, start, batch.sku, "Reserve", address);
    expect(pageText(first.panel)).toContain("Stock reserved. XLR Cables × 3.");
    expect(offerRows(first.panel)).toEqual([unit]);
    const second = await pressStock(
      app,
      first.panel,
      tent.sku,
      "Reserve",
      address,
    );
    complete(second.panel, address);
    expect(pageText(second.panel)).toContain("Stock reserved. Tent one × 1.");
    expect(detailRows(second.page)).toContainEqual([
      batch.name,
      batch.sku,
      "3",
      "0",
      "Check out Cancel reservation",
    ]);
    const released = await pressStock(
      app,
      second.page,
      batch.sku,
      "Cancel reservation",
      address,
    );
    expect(pageText(released.panel)).toContain(
      "Reservation cancelled. XLR Cables × 3.",
    );
    expect(offerRows(released.panel)).toEqual([cables]);
    expect(quantity(released.panel)).toBe("3");
  });

  it("combines direct and pool needs, caps the default at free stock and still offers extras", async () => {
    const room = await stockRoom();
    const { api, app, listing } = room;
    const pool = await addPool(api, "Stage cables");
    const cables = await addBulkItem(room, { pool_id: pool.id, quantity: 4 });
    const spare = await addBulkItem(room, {
      name: "Spare leads",
      pool_id: pool.id,
      sku: "LEAD",
    });
    await link(api, listing.id, cables, 2);
    await linkPoolListing(api, pool.id, listing.id, 3);
    const id = await addBooking(api, listing, { name: "Alex" });
    const { base, booking, section } = await stockBooking(app, id);
    const path = `${base}?booking=${booking}`;
    const start = pageRegion(section, RESULTS, "Stage cables");
    expect(pageText(start)).toContain(
      "Stage cables: choose 3 more from this pool.",
    );
    expect(offerRows(start).map(([, sku, , , gap]) => [sku, gap])).toEqual([
      [cables.sku, "5"],
      [spare.sku, "3"],
    ]);
    expect(quantity(start)).toBe("4");
    const first = await pressStock(app, start, cables.sku, "Reserve", path);
    expect(pageText(first.panel)).toContain(
      "Stage cables: choose 1 more from this pool.",
    );
    expect(offerRows(first.panel)).toEqual([
      [
        `${cables.name} ${pool.name}`,
        cables.sku,
        "B1",
        "Reserved",
        "1",
        "0",
        "",
      ],
      [
        `${spare.name} ${pool.name}`,
        spare.sku,
        "B1",
        "Available",
        "1",
        "12",
        "Quantity (max 12) Reserve Check out now",
      ],
    ]);
    expect(quantity(first.panel)).toBe("1");
    expect(pageText(pageRegion(first.panel, "td[id]", "Next choice"))).toBe(
      `${spare.name} ${pool.name}`,
    );
    const last = await pressStock(app, first.panel, spare.sku, "Reserve", path);
    complete(last.panel, path);
    expect(pageText(last.panel)).not.toContain(pool.name);
    const sku = `${path}&sku=${spare.sku}`;
    const exact = await results(app, sku);
    for (const panel of [await results(app, `${path}&all=1`), exact]) {
      expect(quantity(panel)).toBe("1");
      expect(offerRows(panel)).toContainEqual([
        spare.name,
        spare.sku,
        "B1",
        "Reserved",
        "12",
        "0",
        "11",
        "Quantity (max 11) Reserve Check out now",
      ]);
    }
    const extra = await pressStock(app, exact, spare.sku, "Reserve", sku);
    expect(tableRows(extra.panel)[0]?.slice(0, 7)).toEqual([
      spare.name,
      spare.sku,
      "B1",
      "Reserved",
      "12",
      "0",
      "10",
    ]);
    const extras = detailRows(extra.page)
      .filter((row) => row[4] === "Check out Cancel reservation")
      .map((row) => row[3]);
    expect(extras.toSorted()).toEqual(["0", "0", "1"]);
    complete(await results(app, path), path);
  });

  it("shows the name of an empty pool without claiming that the booking is complete", async () => {
    const { api, app, listing } = await stockRoom();
    const pool = await addPool(api, "Stage Microphones");
    await linkPoolListing(api, pool.id, listing.id, 2);
    const id = await addBooking(api, listing, { name: "Kai" });
    const { base, booking, section } = await stockBooking(app, id);
    const path = `${base}?booking=${booking}`;
    const panel = pageRegion(section, RESULTS, pool.name);
    expect(offerRows(panel)).toEqual([]);
    expect(pageText(panel)).toContain(
      "Stage Microphones: choose 2 more from this pool.",
    );
    expect(pageText(panel)).toContain(
      "No items match. Check the stock links for this booking.",
    );
    expect(pageText(section)).not.toContain("All stock reserved.");
    expect(pageText(await results(app, `${path}&all=1`))).toContain(
      "No stock items to show.",
    );
    const end = await results(app, `${path}&after=1`);
    expect(pageText(end)).toContain(
      "Check the first page for items still needed.",
    );
    expect(findLinkByText(end, "First page")?.href).toBe(path);
  });
});
