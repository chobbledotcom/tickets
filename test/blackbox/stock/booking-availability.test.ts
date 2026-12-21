import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { requireValue } from "#shared/required-value.ts";
import {
  deliverPayment,
  useCardShop,
} from "#test/blackbox/bookings/card-shop.ts";
import { attendeeIds } from "#test/blackbox/bookings/discos.ts";
import { addDailyRig } from "#test/blackbox/bookings/edit-lines.ts";
import { type App, createApp, inProcess } from "#test/blackbox/driver.ts";
import {
  activityLogEntries,
  expectAbsentAll,
  tableRows,
} from "#test/blackbox/record-pages.ts";
import { addBooking, addListing } from "#test/blackbox/seed.ts";
import {
  formToken,
  loggedIn,
  READ_ONLY_ENV,
  toggleFeature,
} from "#test/blackbox/settings.ts";
import { placeHold } from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  addItem,
  addRetiredItem,
  attach,
  bookTwoDates,
  itemBody,
  link,
  listedItems,
  moveItem,
  PATH,
  savedItem,
  stockRoom,
  stockRoomWithListing,
} from "#test/blackbox/stock/items.ts";
import { addLocation, inTurn } from "#test/blackbox/stock/locations.ts";
import { addPool, linkPoolListing } from "#test/blackbox/stock/pools.ts";
import {
  checkLink,
  offerRows,
  RESULTS,
  results,
} from "#test/blackbox/stock/reservations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { createTestScannerSession } from "#test-utils/role-sessions.ts";
import {
  createTestAgentSession,
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";
import { testWithSetting } from "#test-utils/settings.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";
import { findLinkByText, pageText } from "#test-utils/test-browser/parsing.ts";
import {
  selectedEntries,
  selectForm,
} from "#test-utils/test-browser/pressing.ts";

const invalid = async (app: App, path: string) => {
  const page = await app.get(path);
  expect(page.status).toBe(200);
  expect(pageText(page)).toContain(
    "Choose a current booking and check the search details.",
  );
  expect(pageRoot(page).querySelector(RESULTS)).toBeNull();
  return page;
};

const skus = (panel: Element) => tableRows(panel).map(([, sku]) => sku);

const cableOffer = (status: string, held: string, free: string) => [
  [
    "XLR Cables",
    "CBL-XLR",
    "B1",
    status,
    "12",
    held,
    free,
    `Quantity (max ${free}) Reserve`,
  ],
];

const search = (app: App, panel: Element, sku: string) => {
  const form = selectForm(panel, "Search", ["sku"]);
  expect(form.method).toBe("get");
  const query = selectedEntries(form).map(([key, value]) => [
    key,
    key === "sku" ? sku : value,
  ]);
  return results(app, `${form.action}?${new URLSearchParams(query)}`);
};

describeWithEnv("stock availability for a booking", { db: true }, () => {
  const { checkedOut } = useCardShop();

  it("shows each direct item, required part and pool member once without a hold or a claim of readiness", async () => {
    const room = await stockRoom();
    const { api, app, listing } = room;
    const pool = await addPool(api, "Shelters");
    const tent = await addItem(api, itemBody(room, { pool_id: pool.id }));
    const ropes = await addBulkItem(room, { name: "Ropes", sku: "ROPE" });
    const pegs = await addBulkItem(room, { name: "Pegs", sku: "PEG" });
    const spare = await addItem(
      api,
      itemBody(room, { name: "Spare", pool_id: pool.id, sku: "TENT-02" }),
    );
    await attach(api, tent, ropes, 2);
    await attach(api, tent, pegs, 1, false);
    await link(api, listing.id, tent, 1);
    await linkPoolListing(api, pool.id, listing.id);
    const id = await addBooking(api, listing, { name: "Sam" });
    const hold = await placeHold(api, ropes, "Private recipient", undefined, 5);
    await moveItem(api, spare.id, "report_damaged", spare.revision);
    const before = await listedItems(api);
    const log = await activityLogEntries(app);
    const { path } = await checkLink(app, id);
    const panel = await results(app, path);
    expect(offerRows(panel)).toEqual([
      [
        "Tent one",
        "TENT-01",
        "B1",
        "Available",
        "1",
        "0",
        "1",
        "ROPE: 2 per item, 7 free. Include required parts (max 1) Reserve",
      ],
      [
        "Ropes",
        "ROPE",
        "B1",
        "Reserved",
        "12",
        "5",
        "7",
        "Quantity (max 7) Reserve",
      ],
      ["Spare", "TENT-02", "B1", "Damaged", "1", "0", "0", ""],
    ]);
    const quantity = panel.querySelector(
      'input[type="number"][name="quantity"]',
    );
    const kit = panel.querySelector(
      'input[type="checkbox"][name="includeKit"]',
    );
    expect(quantity?.getAttribute("max")).toBe("7");
    expect(kit?.getAttribute("value")).toBe("1");
    expect(pageText(panel)).not.toMatch(/ready|complete kit/i);
    expectAbsentAll(panel.outerHTML, [hold.held_for, spare.scan_token]);
    expect(await listedItems(api)).toEqual(before);
    expect((await api.get(`${PATH}/${ropes.id}/holds`)).body).toEqual({
      holds: [hold],
    });
    expect(await activityLogEntries(app)).toEqual(log);
  });

  it("limits the number of kits by whole sets of parts, not by the batch size", async () => {
    const room = await stockRoom();
    const { api, app, listing } = room;
    const kits = await addBulkItem(room, {
      name: "Lights",
      quantity: 5,
      sku: "LIGHT",
    });
    const leads = await addBulkItem(room, { quantity: 8 });
    await attach(api, kits, leads, 3);
    await link(api, listing.id, kits, 1);
    const id = await addBooking(api, listing, { name: "Nico" });
    const { path } = await checkLink(app, id);
    const panel = await results(app, `${path}&sku=LIGHT`);
    const choice = selectForm(panel, "Reserve", ["quantity", "includeKit"]);
    expect(pageText(choice.form)).toBe(
      "Quantity (max 5) CBL-XLR: 3 per item, 8 free. Include required parts (max 2) Reserve",
    );
  });

  it("pages both lists by item id and finds an exact SKU outside the first page and the booking", async () => {
    const room = await stockRoom();
    const { api, app, listing } = room;
    const pool = await addPool(api, "Stage lights");
    const numbers = Array.from({ length: 21 }, (_, i) => 31 - i);
    const items = await inTurn(numbers, (n) =>
      addItem(
        api,
        itemBody(room, { name: `Light ${n}`, pool_id: pool.id, sku: `L-${n}` }),
      ),
    );
    const extra = await addRetiredItem(api, itemBody(room));
    await linkPoolListing(api, pool.id, listing.id);
    const id = await addBooking(api, listing, { name: "Stage crew" });
    const { path } = await checkLink(app, id);
    const all = `${path}&all=1`;
    const first = items.slice(0, 20).map((item) => item.sku);
    const last = requireValue(items[19], "Missing page boundary");
    for (const address of [path, all]) {
      const panel = await results(app, address);
      expect(skus(panel)).toEqual(first);
      const next = `${address}&after=${last.id}`;
      expect(findLinkByText(panel, "Next page")?.href).toBe(next);
      const tail = await results(app, next);
      expect(skus(tail)).toEqual(
        address === all ? ["L-11", extra.sku] : ["L-11"],
      );
      expect(findLinkByText(tail, "Next page")).toBeNull();
      expect(findLinkByText(tail, "First page")?.href).toBe(address);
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
      expect(skus(blank)).toEqual(first);
      expect(findLinkByText(blank, "Next page")?.href).toBe(
        `${all}&after=${last.id}`,
      );
    }
  });

  testWithSetting(
    "uses the site day for an evening show and rolls an undated check forward at midnight",
    { timezone: "America/New_York" },
    async () => {
      using clock = new FakeTime("2027-01-03T04:59:59.999Z");
      const room = await stockRoom();
      const { api, app, listing } = room;
      const show = await addListing(api, {
        date: "2027-01-04T04:00:00Z",
        max_attendees: 5,
        name: "Late show",
      });
      const cables = await addBulkItem(room);
      const book = async (event: typeof listing) => {
        await link(api, event.id, cables, 3);
        const id = await addBooking(api, event, { name: "Jo" });
        return (await checkLink(app, id)).path;
      };
      const undated = await book(listing);
      const dated = await book(show);
      await placeHold(api, cables, "Choir", "2027-01-02", 2);
      await placeHold(api, cables, "Stage", "2027-01-03", 6);
      const today = await results(app, undated);
      expect(pageText(today)).toContain("Available today");
      expect(offerRows(today)).toEqual(cableOffer("Reserved", "8", "4"));
      const tomorrow = await results(app, dated);
      expect(pageText(tomorrow)).toContain("Available for this booking");
      const remaining = cableOffer("Reserved", "6", "6");
      expect(offerRows(tomorrow)).toEqual(remaining);
      clock.tick(1);
      expect(offerRows(await results(app, undated))).toEqual(remaining);
    },
  );

  it("counts a new hold during a daily booking but not on the next booking or after the last day", async () => {
    using clock = new FakeTime("2027-01-01T23:59:59.999Z");
    const room = await stockRoom();
    const { api, app } = room;
    const daily = await addDailyRig(api, "Sound desk");
    const cables = await addBulkItem(room);
    await link(api, daily.id, cables, 1);
    const id = await bookTwoDates(api, daily.id);
    const first = await checkLink(app, id, "2 Jan 27");
    const next = await checkLink(app, id, "4 Jan 27");
    clock.tick(48 * 3_600_000);
    const owner = await loggedIn();
    await placeHold(api, cables, "Crew", "2027-01-03", 9);
    expect(offerRows(await results(owner, first.path))).toEqual(
      cableOffer("Reserved", "9", "3"),
    );
    expect(offerRows(await results(owner, next.path))).toEqual(
      cableOffer("Available", "0", "12"),
    );
    clock.tick(1);
    const stale = await invalid(owner, first.path);
    expect(findLinkByText(stale, "Check availability")?.href).toBe(next.path);
    expect(stale.html).not.toContain(`href="${first.path}"`);
  });

  it("keeps a future check at zero until check-in and reads custody again on replay", async () => {
    using _clock = new FakeTime("2027-01-01T12:00:00Z");
    const room = await stockRoom();
    const { api, app } = room;
    const show = await addListing(api, {
      date: "2027-02-08T12:00:00Z",
      max_attendees: 5,
      name: "Exhibition",
    });
    const tent = await addItem(api, itemBody(room));
    await link(api, show.id, tent, 1);
    const id = await addBooking(api, show, { name: "Lou" });
    const { path } = await checkLink(app, id);
    const out = savedItem(
      await moveItem(api, tent.id, "check_out", tent.revision),
    );
    expect(tableRows(await results(app, path))).toEqual([
      ["Tent one", "TENT-01", "B1", "Checked out", "1", "0", "0"],
    ]);
    await moveItem(api, tent.id, "check_in", out.revision);
    expect(tableRows(await results(app, path))).toEqual([
      ["Tent one", "TENT-01", "B1", "Available", "1", "0", "1", "Reserve"],
    ]);
  });

  it("rejects foreign, unknown, malformed and duplicate choices without stock or customer details", async () => {
    const room = await stockRoomWithListing("Private venue");
    const { api, app, listing, secondListing } = room;
    const item = await addBulkItem(room);
    await link(api, secondListing.id, item, 1);
    const sam = await addBooking(api, listing, { name: "Sam" });
    const other = await addBooking(api, secondListing, { name: "Ali Reed" });
    const { base, booking, path } = await checkLink(app, sam);
    const foreign = await checkLink(app, other);
    expect(skus(await results(app, foreign.path))).toEqual([item.sku]);
    expect(pageText(await results(app, path))).toContain(
      "No stock matches this booking.",
    );
    for (const query of [
      `booking=${foreign.booking}&all=1`,
      "booking=999999",
      "booking=0",
      "booking=1.5",
      `sku=${item.sku}`,
      ...[
        `booking=${booking}`,
        "all=0",
        "all=1&all=1",
        "after=",
        "after=-1",
        "after=1&after=1",
        "sku=A&sku=B",
        "sku=A&all=1",
        "sku=A&after=1",
        `sku=${"A".repeat(65)}`,
      ].map((tail) => `booking=${booking}&${tail}`),
    ]) {
      const page = await invalid(app, `${base}?${query}`);
      expectAbsentAll(page.html, ["Ali Reed", "Private venue", item.name]);
    }
  });

  it("refuses a saved warehouse search after a refund", async () => {
    const { checkout, opened } = await checkedOut();
    expect((await deliverPayment(opened, checkout)).status).toBe(200);
    const { api, owner } = opened;
    const buyers = await attendeeIds(api, opened.listing);
    const id = requireValue(buyers[0], "No paid buyer");
    await toggleFeature(owner, await formToken(owner), "warehouse", true);
    const bin = await addLocation(api, ["bin", "Refunds"]);
    const item = await addBulkItem({ api, bin });
    const { path } = await checkLink(owner, id);
    const searchPath = `${path}&sku=${item.sku}`;
    expect(skus(await results(owner, searchPath))).toEqual([item.sku]);
    const refund = await owner.submit(`/admin/attendees/${id}/refund`, {
      confirmIdentifier: "Sealed Buyer",
    });
    expect(refund.location).toContain(`/admin/attendees/${id}/actions`);
    const page = await invalid(owner, searchPath);
    expectAbsentAll(page.html, ["Check availability", item.name]);
  });

  it("restricts a saved search to Warehouse owners and managers even in read-only mode", async () => {
    const room = await stockRoom();
    const { api, app, listing } = room;
    const cables = await addBulkItem(room);
    const id = await addBooking(api, listing, { name: "Drew Cross" });
    const { path } = await checkLink(app, id);
    const address = `${path}&all=1`;
    const manager = createApp(inProcess, await createTestManagerSession());
    const blocked = [
      await createTestAgentSession(),
      await createTestEditorSession(),
      await createTestScannerSession(),
    ];
    {
      using _readOnly = withEnv(READ_ONLY_ENV);
      for (const viewer of [app, manager]) {
        const panel = await results(viewer, address);
        expect(skus(panel)).toEqual([cables.sku]);
        expect(panel.querySelector('form[method="post"]')).toBeNull();
      }
      for (const { cookie } of blocked) {
        const denied = await createApp(inProcess, cookie).get(address);
        expect(denied.status).toBe(403);
        expectAbsentAll(denied.html, ["Drew Cross", cables.sku, cables.name]);
      }
    }
    await toggleFeature(app, await formToken(app), "warehouse", false);
    expect((await app.get(address)).status).toBe(404);
  });
});
