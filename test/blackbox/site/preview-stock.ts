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
  detailRows,
  offerRows,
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
  const booking = pageRegion(stock, "section[data-booking-id]", "Booking");
  expect(pageText(booking)).toContain(PREVIEW_LISTING.name);
  expect(detailRows(booking).toSorted()).toEqual([
    ["Microphone Clips", "MIC-CLIP", "2", "0", "2"],
    ["PA Speaker", "PA-01", "1", "0", "1"],
    ["Stage Microphone", "MIC-01", "1", "0", "1"],
    [PREVIEW_STOCK_POOL.name, "2", "0", "2"],
    ["Vocal Microphone", "MIC-02", "1", "0", "1"],
    ["XLR Cable Pack", "CBL-XLR", "13", "0", "13"],
  ]);

  const results = pageRegion(booking, RESULTS, "Available today");
  expectIncludesAll(pageText(results), [
    "Available today",
    PREVIEW_STOCK_POOL.name,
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
  const offers = offerRows(results);
  expect(offers).toContainEqual([
    `Vocal Microphone ${PREVIEW_STOCK_POOL.name}`,
    "MIC-02",
    "WH1/A/S01",
    "Available",
    "3",
    "1",
    "MIC-CLIP: 1 per item, 2 free. Include required parts (max 1) Reserve Check out now",
  ]);
  expect(offers).toContainEqual([
    "XLR Cable Pack",
    "CBL-XLR",
    "WH1/A/B01",
    "Reserved",
    "13",
    "9",
    "Quantity (max 9) Reserve Check out now",
  ]);
  expect(
    offers.map(([, sku, , status, gap, free]) => [sku, status, gap, free]),
  ).toEqual([
    ["PA-01", "Checked out", "1", "0"],
    ["MIC-01", "Reserved", "1", "0"],
    ["CBL-XLR", "Reserved", "13", "9"],
    ["MIC-CLIP", "Reserved", "2", "2"],
    ["MIC-02", "Available", "3", "1"],
    ["MIC-03", "Damaged", "2", "0"],
    ["MIC-04", "Reserved", "2", "0"],
  ]);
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
  expect(detailRows(section)).toContainEqual([
    "Handheld Microphone",
    sku,
    "1",
    "0",
    "Reserved",
    "Check out Cancel reservation",
  ]);
  expectIncludesAll(pageText(section), ["CBL-XLR", "WH1/A/B01", "Return"]);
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
    expect(detailRows(after.section)).toContainEqual([
      PREVIEW_STOCK_POOL.name,
      "2",
      "0",
      "2",
    ]);
    expect(pageText(after.section)).not.toContain("Cancel reservation");
    expect(detailRows(after.section)).toContainEqual([
      "XLR Cable Pack",
      PREVIEW_CHECKOUT.sku,
      "13",
      "0",
      "13",
    ]);
  };
};
