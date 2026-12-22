import { expect } from "@std/expect";
import { t } from "#i18n";
import {
  PREVIEW_ATTENDEES,
  PREVIEW_LISTING,
  PREVIEW_LISTINGS,
} from "#scripts/preview/fixtures.ts";
import {
  PREVIEW_CHECKOUT,
  PREVIEW_HOLDS,
  PREVIEW_RESERVATION,
  PREVIEW_STOCK_ITEMS,
  PREVIEW_STOCK_LISTINGS,
  PREVIEW_STOCK_LOCATIONS,
  PREVIEW_STOCK_POOL,
} from "#scripts/preview/stock-fixtures.ts";
import { planStatusTrail } from "#scripts/preview/warehouse.ts";
import { requireValue } from "#shared/required-value.ts";
import { codeOf, depthOf, inTreeOrder } from "#shared/stock/hierarchy.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import type { App } from "#test/blackbox/driver.ts";
import { listRows, tableRows } from "#test/blackbox/record-pages.ts";
import { returnUnit } from "#test/blackbox/stock/handover.ts";
import { LIST } from "#test/blackbox/stock/items.ts";
import {
  cancelReservation,
  needRows,
  packingRows,
  RESULTS,
  stockBooking,
} from "#test/blackbox/stock/reservations.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import {
  findAllLinks,
  findLinkByText,
  pageRegion,
  pageText,
} from "#test-utils/test-browser/parsing.ts";

export const expectPreviewStock = async (owner: App) => {
  const locations = await listRows(owner, "/admin/stock/locations");
  expect(locations.map(([label, , , status]) => [label, status])).toEqual(
    inTreeOrder(PREVIEW_STOCK_LOCATIONS).map(({ events, path }) => [
      `${"— ".repeat(depthOf(path))}${codeOf(path)}`,
      t(
        `stock.location_status.${planStatusTrail(STOCK_SYSTEM.machines.location, events).status}`,
      ),
    ]),
  );
  const itemList = await owner.get(LIST);
  const items = tableRows(itemList);
  const listingsBySku = Map.groupBy(
    PREVIEW_STOCK_LISTINGS,
    (link): string => link.itemSku,
  );
  expect(
    items.map(([sku, , location, status, qty, , , linked]) => [
      sku,
      qty,
      status,
      location,
      linked,
    ]),
  ).toEqual(
    PREVIEW_STOCK_ITEMS.map(({ body, events, locationPath }) => {
      const names = (listingsBySku.get(body.sku) ?? []).map(
        (link) => link.listingName,
      );
      return [
        body.sku,
        String(body.quantity),
        PREVIEW_HOLDS.some((hold) => hold.sku === body.sku)
          ? "Reserved"
          : t(
              `stock.item_status.${planStatusTrail(STOCK_SYSTEM.machines.item, events).status}`,
            ),
        locationPath,
        names.length === 0 ? "—" : names.join(", "),
      ];
    }),
  );
  const firstItemPage = await owner.get(`${LIST}/1`);
  const firstItemHistory = tableRows(firstItemPage)
    .filter((row) => row.length === 4)
    .map(([, ...rest]) => rest);
  const expectedStatusMoves = planStatusTrail(
    STOCK_SYSTEM.machines.item,
    PREVIEW_STOCK_ITEMS[0].events,
  )
    .trail.toReversed()
    .map(([from, to]) => [
      t("stock.movement.kind.status_change"),
      t(`stock.item_status.${from}`),
      t(`stock.item_status.${to}`),
    ]);
  expect(firstItemHistory.slice(0, expectedStatusMoves.length)).toEqual(
    expectedStatusMoves,
  );
  expect(firstItemHistory[expectedStatusMoves.length]?.slice(0, 2)).toEqual([
    t("stock.movement.kind.receive"),
    "—",
  ]);
  expectIncludesAll(firstItemPage.html, [
    t("stock.listings.heading"),
    PREVIEW_LISTINGS[0].name,
    PREVIEW_LISTINGS[1].name,
    PREVIEW_LISTINGS[2].name,
    PREVIEW_LISTINGS[3].name,
    t("stock.listings.attach"),
    t("stock.kit.accessories_heading"),
    "CBL-XLR",
    "MIC-01",
    "9 available, 13 needed",
    "STND-01",
  ]);

  const links = findAllLinks(itemList);
  const openItem = (name: string) => {
    const { href } = requireValue(
      links.find((link) => link.text === name),
      `Missing preview link for ${name}`,
    );
    expect(href).toMatch(/^\/admin\/stock\/items\/\d+$/);
    return owner.get(href);
  };
  const cablesPage = await openItem("XLR Cable Pack");
  expectIncludesAll(cablesPage.html, [
    PREVIEW_LISTINGS[0].name,
    PREVIEW_LISTINGS[1].name,
    t("stock.listings.attach"),
    t("stock.kit.parents_heading"),
    "PA-01",
    "AMP-01",
    "MIC-01",
  ]);

  const ampPage = await openItem("Backup Amplifier");
  expectIncludesAll(ampPage.html, [
    t("stock.listings.none"),
    t("stock.listings.attach"),
  ]);

  const bigShowStock = await owner.get("/admin/listing/1/stock");
  expectIncludesAll(bigShowStock.html, [
    t("stock.listing_stock.heading"),
    t("stock.listing_stock.pools_heading"),
    PREVIEW_STOCK_POOL.name,
    "PA-01",
    "MIC-01",
    "CBL-XLR",
    "AMP-01 — Backup Amplifier",
    t("stock.listing_stock.attach"),
  ]);
  const unlinkedListingStock = await owner.get("/admin/listing/3/stock");
  expectIncludesAll(unlinkedListingStock.html, [
    t("stock.listing_stock.none"),
    t("stock.listing_stock.attach"),
  ]);

  const customers = await owner.get("/admin/attendees");
  const customer = requireValue(
    findLinkByText(customers, PREVIEW_ATTENDEES[0].name),
    "Missing preview customer link",
  );
  const stockPath = `${customer.href}/stock`;
  expect((await owner.get(customer.href)).html).toContain(
    `href="${stockPath}"`,
  );
  const stock = await owner.get(stockPath);
  expect(pageText(stock)).toContain("Packing list");
  const booking = pageRegion(stock, "section[data-booking-id]", "Booking");
  expect(pageText(booking)).toContain(PREVIEW_LISTING.name);
  const results = pageRegion(booking, RESULTS, "Available today");
  const pool = pageRegion(results, ".packing-pool", PREVIEW_STOCK_POOL.name);
  expectIncludesAll(pageText(pool), [
    PREVIEW_STOCK_POOL.name,
    "Quantity needed: 2 · Assigned: 0 · Still needed: 2",
  ]);
  expectIncludesAll(pageText(results), [
    "Available today",
    `+ 2 from ${PREVIEW_STOCK_POOL.name}`,
  ]);
  const bookingId = requireValue(
    booking.getAttribute("data-booking-id"),
    "Big Show",
  );
  const [unitHold] = PREVIEW_HOLDS;
  const transfer = await owner.get(
    `${stockPath}?booking=${bookingId}&sku=${unitHold.sku}`,
  );
  expectIncludesAll(transfer.html, [unitHold.heldFor, "Review transfer"]);
  const rows = packingRows(results);
  expect(
    rows
      .map(({ name, sku, status, needed, reserved, out, gap, free }) => [
        name,
        sku,
        status,
        needed,
        reserved,
        out,
        gap,
        free,
      ])
      .toSorted(),
  ).toEqual([
    ["Handheld Microphone", "MIC-04", "Reserved", "0", "0", "0", "2", "0"],
    ["Microphone Clips", "MIC-CLIP", "", "2", "0", "0", "2", "2"],
    ["PA Speaker", "PA-01", "Checked out", "1", "0", "0", "1", "0"],
    ["Spare Microphone", "MIC-03", "Damaged", "0", "0", "0", "2", "0"],
    ["Stage Microphone", "MIC-01", "Reserved", "1", "0", "0", "1", "0"],
    ["Vocal Microphone", "MIC-02", "", "1", "0", "0", "1", "1"],
    ["XLR Cable Pack", "CBL-XLR", "", "13", "0", "0", "13", "9"],
  ]);
  expect(rows.find(({ sku }) => sku === "MIC-02")).toMatchObject({
    actions:
      "Required parts MIC-CLIP: 1 per item, 2 free. Include required parts (max 1) Reserve Check out now",
    location: "WH1/A/S01",
  });
  expect(rows.find(({ sku }) => sku === "CBL-XLR")).toMatchObject({
    actions: "Quantity (max 9) Reserve Check out now",
    location: "WH1/A/B01",
  });
};

/** Follow the saved reservation from the item to the customer's booking. */
export const releasePreviewStock = async (owner: App) => {
  const { customer, sku } = PREVIEW_RESERVATION;
  const customers = await owner.get("/admin/attendees");
  const { href } = requireValue(
    findLinkByText(customers, customer.name),
    "Missing preview customer",
  );
  const id = Number(href.split("/").at(-1));
  const { base, booking, section } = await stockBooking(owner, id);
  const rows = packingRows(section);
  expect(rows.find((row) => row.sku === sku)).toMatchObject({
    actions: "Check out Cancel reservation",
    extra: "",
    name: "Handheld Microphone",
    out: "0",
    reserved: "1",
  });
  expect(rows.find((row) => row.sku === PREVIEW_CHECKOUT.sku)).toMatchObject({
    actions: expect.stringContaining("Return 3 to WH1/A/B01"),
    location: "WH1/A/B01",
    out: "3",
  });
  const deepLink = `${base}?booking=${booking}`;
  const overview = await owner.get(href);
  const feature = await owner.get("/admin/features/warehouse");
  expectIncludesAll(feature.html, [
    customer.name,
    `href="${base}"`,
    "Orders with stock reservations: 1.",
  ]);
  const item = requireValue(
    findLinkByText(overview, "Handheld Microphone"),
    "Missing microphone link",
  );
  for (const page of [overview, await owner.get(item.href)]) {
    expectIncludesAll(page.html, ["Stock reservations", `href="${deepLink}"`]);
  }
  await cancelReservation(owner, id, sku);
  const returned = await returnUnit(owner, id, PREVIEW_CHECKOUT.sku, "batch");
  expect(returned.status).toBe(302);
  return async () => {
    const after = await stockBooking(owner, id);
    const needs = needRows(after.section);
    expect(needs).toContainEqual([PREVIEW_STOCK_POOL.name, "2", "0", "2"]);
    expect(pageText(after.section)).not.toContain("Cancel reservation");
    expect(needs).toContainEqual([
      "XLR Cable Pack",
      PREVIEW_CHECKOUT.sku,
      "13",
      "0",
      "13",
    ]);
    expect(pageText(after.section)).not.toContain("Return 3 to WH1/A/B01");
  };
};
