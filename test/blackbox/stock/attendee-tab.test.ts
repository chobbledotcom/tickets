import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { requireValue } from "#shared/required-value.ts";
import { expectApiError } from "#test/blackbox/api.ts";
import {
  deliverPayment,
  useCardShop,
} from "#test/blackbox/bookings/card-shop.ts";
import { attendeeIds } from "#test/blackbox/bookings/discos.ts";
import {
  addDailyRig,
  editLineIndexFor,
} from "#test/blackbox/bookings/edit-lines.ts";
import { type App, createApp, inProcess } from "#test/blackbox/driver.ts";
import {
  activityLogEntries,
  expectAbsentAll,
  tableRows,
} from "#test/blackbox/record-pages.ts";
import { addBooking, addListing, createdId } from "#test/blackbox/seed.ts";
import { createServiceEvent } from "#test/blackbox/servicing/cost-forms.ts";
import {
  formToken,
  openBareApiShop,
  READ_ONLY_ENV,
  toggleFeature,
} from "#test/blackbox/settings.ts";
import { placeHold } from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  addItem,
  attach,
  bookTwoDates,
  itemBody,
  LIST,
  link,
  listedItems,
  PATH,
  stockRoom,
  stockRoomWithListing,
} from "#test/blackbox/stock/items.ts";
import { addLocation } from "#test/blackbox/stock/locations.ts";
import {
  addPool,
  linkPoolListing,
  POOLS_LIST,
} from "#test/blackbox/stock/pools.ts";
import {
  needRows,
  packingRows,
  RESULTS,
  results,
  stockRoot,
} from "#test/blackbox/stock/reservations.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { createTestScannerSession } from "#test-utils/role-sessions.ts";
import {
  createTestAgentSession,
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";
import { pageRegion, pageText } from "#test-utils/test-browser/parsing.ts";

const attendeePath = (id: number) => `/admin/attendees/${id}`;

const stockTab = async (app: App, id: number) => {
  const page = await app.get(`${attendeePath(id)}/stock`);
  expect(page.status).toBe(200);
  const root = stockRoot(page);
  const text = pageText(root);
  expect(text).toContain("Packing list");
  const bookings = [...root.querySelectorAll("section[data-booking-id]")];
  return { bookings, html: page.html, text };
};

const bookingFor = (bookings: Element[], label: string) =>
  requireValue(
    bookings.find((section) => pageText(section).includes(label)),
    `The Stock tab shows no booking for ${label}`,
  );

const expectNoBookings = async (app: App, id: number) => {
  const tab = await stockTab(app, id);
  expect(tab.bookings).toHaveLength(0);
  expect(tab.text).toContain("No stock needed.");
  expect(tab.html).not.toContain("CBL-XLR");
};

describeWithEnv("the customer Stock tab", { db: true }, () => {
  const { checkedOut } = useCardShop();

  it("hides Stock and refuses its address while Warehouse is off", async () => {
    const { api, app, csrfToken } = await openBareApiShop();
    const listing = await addListing(api, { max_attendees: 5, name: "Hall" });
    const id = await addBooking(api, listing, { name: "Lee" });
    const path = attendeePath(id);
    const overview = await app.get(path);
    expect(overview.status).toBe(200);
    expect(overview.html).not.toContain(`${path}/stock`);
    expect((await app.get(`${path}/stock`)).status).toBe(404);

    expect((await app.postRaw(`${path}/stock`, { csrfToken })).status).toBe(
      404,
    );
    await toggleFeature(app, csrfToken, "warehouse", true);
    expect((await app.get(path)).html).toContain(`href="${path}/stock`);
    const { bookings } = await stockTab(app, id);
    expect(bookings).toHaveLength(1);
    expectIncludesAll(pageText(bookingFor(bookings, "Hall")), [
      "No date",
      "Booked: 1",
      "No stock needed.",
    ]);
    expect((await app.postRaw(`${path}/stock`, { csrfToken })).status).toBe(
      400,
    );
  });

  it("admits a manager in read-only mode but not an editor, agent or scanner", async () => {
    const room = await stockRoom();
    const { api, listing } = room;
    const cables = await addBulkItem(room);
    await link(api, listing.id, cables, 3);
    const id = await addBooking(api, listing, { name: "Morgan Reed" });
    const path = attendeePath(id);
    const manager = createApp(inProcess, await createTestManagerSession());
    for (const session of [
      createTestAgentSession,
      createTestEditorSession,
      createTestScannerSession,
    ]) {
      const visitor = createApp(inProcess, (await session()).cookie);
      const denied = await visitor.get(`${path}/stock`);
      expect(denied.status).toBe(403);
      expectAbsentAll(denied.html, ["Morgan Reed", cables.sku, cables.name]);
    }

    using _readOnly = withEnv(READ_ONLY_ENV);
    expect((await manager.get(path)).html).toContain(`href="${path}/stock`);
    const { bookings } = await stockTab(manager, id);
    const booking = bookingFor(bookings, "Tent");
    expect(booking.querySelector(".packing-list form")).toBeNull();
    expect(needRows(booking)).toEqual([
      ["XLR Cables", "CBL-XLR", "3", "0", "3"],
    ]);
  });

  it("counts shared parts once per need and keeps held stock separate from the need", async () => {
    using _clock = new FakeTime("2027-01-01T12:00:00Z");
    const room = await stockRoom();
    const { app, api } = room;
    const show = await addListing(api, {
      date: "2027-01-12T09:30:00Z",
      max_attendees: 8,
      max_quantity: 5,
      name: "Concert",
    });
    const kit = await addItem(api, itemBody(room, { name: "Amp", sku: "AMP" }));
    const bag = await addBulkItem(room, { name: "Bag", sku: "BAG" });
    const cables = await addBulkItem(room);
    const ties = await addBulkItem(room, { name: "Cable ties", sku: "TIE" });
    const spare = await addBulkItem(room, { name: "Extra mic", sku: "MIC" });
    await toggleFeature(app, await formToken(app), "servicing", true);
    await createServiceEvent(app, {
      name: "Private repair",
      [`quantity${show.id}`]: "3",
    });
    await link(api, show.id, kit, 1);
    await link(api, show.id, bag, 3);
    await link(api, show.id, cables, 4);
    await attach(api, kit, bag, 2);
    await attach(api, kit, cables, 1);
    await attach(api, bag, cables, 3);
    await attach(api, cables, ties, 2);
    await attach(api, kit, spare, 1, false);
    const id = await addBooking(api, show, { name: "Jo", quantity: 2 });
    const hold = await placeHold(api, cables, "Private recipient");
    const before = await listedItems(api);

    const { bookings, html } = await stockTab(app, id);
    expect(bookings).toHaveLength(1);
    const booking = bookingFor(bookings, "Concert");
    expect(pageText(booking)).toContain("12 Jan 27, 09:30 · Booked: 2");
    const list = pageRegion(booking, ".packing-list", "Packing list");
    expect(Array.from(list.querySelectorAll("th"), pageText)).toEqual([
      "Stock item",
      "Location",
      "Needed",
      "Reserved",
      "Out",
      "Still needed",
      "Free",
      "Actions",
    ]);
    // Each place needs three bags and one loose cable. Each bag needs three cables.
    expect(needRows(booking).toSorted()).toEqual([
      ["Amp", "AMP", "2", "0", "2"],
      ["Bag", "BAG", "6", "0", "6"],
      ["Cable ties", "TIE", "40", "0", "40"],
      ["XLR Cables", "CBL-XLR", "20", "0", "20"],
    ]);
    const held = packingRows(booking).find((row) => row.sku === cables.sku);
    expect(held).toMatchObject({ actions: "", free: "0", status: "Reserved" });
    expectIncludesAll(list.innerHTML, [
      'title="Quantity needed"',
      'title="Checked out"',
    ]);
    expect(list.innerHTML).toContain(`href="${LIST}/${cables.id}`);
    expectAbsentAll(html, [
      spare.name,
      "Private repair",
      hold.held_for,
      cables.scan_token,
    ]);
    expect(await listedItems(api)).toEqual(before);
    expect(await api.get(`${PATH}/${cables.id}/holds`)).toEqual({
      body: { holds: [hold] },
      status: 200,
    });
  });

  it("shows empty pools and does not count a choice or its parts as direct needs", async () => {
    const room = await stockRoom();
    const { api, app, listing } = room;
    const tents = await addPool(api, "Tents");
    const lights = await addPool(api, "Lights");
    const tent = await addItem(api, itemBody(room, { pool_id: tents.id }));
    await attach(api, tent, await addBulkItem(room), 2);
    await linkPoolListing(api, tents.id, listing.id, 3);
    await linkPoolListing(api, lights.id, listing.id, 4);
    const id = await addBooking(api, listing, { name: "Ellis" });

    const { bookings } = await stockTab(app, id);
    const section = bookingFor(bookings, "Tent");
    expect(needRows(section)).toEqual([
      [lights.name, "4", "0", "4"],
      [tents.name, "3", "0", "3"],
    ]);
    const href = `${POOLS_LIST}/${lights.id}`;
    const pool = pageRegion(section, `.packing-pool a[href="${href}"]`, "Pool");
    expect(pageText(pool)).toBe(lights.name);
    expect(packingRows(section)).toMatchObject([
      { gap: "3", needed: "0", sku: tent.sku },
    ]);
    expect(pageText(section)).not.toContain("No stock needed.");
  });

  it("keeps the dates and quantities of two bookings for the same listing separate", async () => {
    const room = await stockRoom();
    const { app, api } = room;
    const { id: listingId } = await addDailyRig(api, "Stage");
    const pool = await addPool(api, "Audio cables");
    const cables = await addBulkItem(room, { pool_id: pool.id });
    await link(api, listingId, cables, 3);
    await linkPoolListing(api, pool.id, listingId, 5);
    const id = await bookTwoDates(api, listingId);
    const { bookings } = await stockTab(app, id);
    expect(bookings).toHaveLength(2);
    const first = bookingFor(bookings, "2 Jan 27 – 3 Jan 27");
    const next = bookingFor(bookings, "4 Jan 27");
    for (const booking of bookings) {
      expect(booking.querySelector(RESULTS)).toBeNull();
    }
    expectIncludesAll(pageText(first), ["Stage", "Booked: 2"]);
    expectIncludesAll(pageText(next), ["Stage", "Booked: 3"]);
    expect(needRows(first)).toEqual([
      ["XLR Cables", "CBL-XLR", "6", "0", "6"],
      [pool.name, "10", "0", "10"],
    ]);
    expect(needRows(next)).toEqual([
      ["XLR Cables", "CBL-XLR", "9", "0", "9"],
      [pool.name, "15", "0", "15"],
    ]);
  });

  it("shows a warning only for the booking whose kit count is unsafe", async () => {
    const room = await stockRoomWithListing("Lights");
    const { app, api, listing, secondListing } = room;
    const packs = await addBulkItem(room, { name: "Packs", sku: "PACK" });
    const poles = await addBulkItem(room, { name: "Poles", sku: "POLE" });
    const clips = await addBulkItem(room, { name: "Clips", sku: "CLIP" });
    const pins = await addBulkItem(room, { name: "Pins", sku: "PIN" });
    const boxes = await addBulkItem(room, { name: "Boxes", sku: "BOX" });
    const bags = await addBulkItem(room, { name: "Bags", sku: "BAG" });
    await link(api, listing.id, boxes, 1_000);
    await attach(api, boxes, bags, 1_000);
    await attach(api, bags, packs, 1_000);
    await attach(api, packs, poles, 1_000);
    await attach(api, poles, clips, 1_000);
    await attach(api, clips, pins, 10);
    await link(api, secondListing.id, pins, 2);
    const pool = await addPool(api, "Spare parts");
    await linkPoolListing(api, pool.id, listing.id);
    const id = await createdId(api, "/api/admin/attendees", "attendee", {
      lines: [
        { listingId: listing.id, quantity: 1 },
        { listingId: secondListing.id, quantity: 1 },
      ],
      name: "Lou",
    });

    const { bookings } = await stockTab(app, id);
    const broken = bookingFor(bookings, "Tent");
    expect(pageText(broken)).toContain(
      "Cannot show the stock needed for this booking. Check the kit links and quantities.",
    );
    expect(pageText(broken)).not.toContain("No stock needed.");
    expect(tableRows(broken)).toEqual([]);
    const check = pageRegion(broken, "a.btn", "Check availability");
    const href = requireValue(check.getAttribute("href"), "Availability");
    const panel = await results(app, href);
    expect(pageText(panel)).not.toContain("All stock reserved.");
    expect(tableRows(panel)).toEqual([]);
    const other = bookingFor(bookings, "Lights");
    expect(needRows(other)).toEqual([["Pins", "PIN", "2", "0", "2"]]);
    expect(pageText(other)).not.toContain("Check the kit links");

    const log = await activityLogEntries(app);
    const path = `${PATH}/${boxes.id}/listings`;
    const refusal = await api.put(`${path}/${listing.id}`, {
      quantity_required: 1,
    });
    const problem =
      "The stock total is too large. Check the kit links and quantities.";
    expectApiError(refusal, 400, problem);
    const address = `${LIST}/${boxes.id}`;
    const detach = `${address}/listings/${listing.id}/detach`;
    const result = await app.submit(address, {}, detach);
    expect(result.status).toBe(302);
    expect(
      (await app.get(requireValue(result.location, "Missing redirect"))).html,
    ).toContain(problem);
    expect((await api.get(path)).body).toEqual({
      listings: [
        {
          listing_id: listing.id,
          quantity_required: 1_000,
          stock_item_id: boxes.id,
        },
      ],
    });
    expect(await activityLogEntries(app)).toEqual(log);
  });

  it("drops a line when the owner keeps it with no quantity", async () => {
    const room = await stockRoom();
    const { app, api, listing } = room;
    const cables = await addBulkItem(room);
    await link(api, listing.id, cables, 2);
    const id = await addBooking(api, listing, { name: "Paz" });
    const path = attendeePath(id);
    const edit = await app.get(`${path}/edit`);
    const index = editLineIndexFor(edit.html, listing.id);
    const saved = await app.submitPage(edit, path, {
      [`noqty${index}`]: "1",
      [`qty${index}`]: "0",
    });
    expect(saved.status).toBe(302);
    await expectNoBookings(app, id);
    const updated = await api.put(
      `${PATH}/${cables.id}/listings/${listing.id}`,
      { quantity_required: 3 },
    );
    expect(updated.status).toBe(200);
  });

  it("removes the stock needed after the owner refunds the booking", async () => {
    const { checkout, opened } = await checkedOut();
    const { owner, api, listing } = opened;
    await toggleFeature(owner, await formToken(owner), "warehouse", true);
    const bin = await addLocation(api, ["bin", "B1"]);
    const cables = await addBulkItem({ api, bin });
    await link(api, listing.id, cables, 2);
    const pool = await addPool(api, "Mics");
    await linkPoolListing(api, pool.id, listing.id);
    expect((await deliverPayment(opened, checkout)).status).toBe(200);
    const [buyer] = await attendeeIds(api, listing);
    const id = requireValue(buyer, "Missing paid booking");
    const { bookings } = await stockTab(owner, id);
    expect(needRows(bookingFor(bookings, "Quiz Night"))).toEqual([
      ["XLR Cables", "CBL-XLR", "4", "0", "4"],
      [pool.name, "2", "0", "2"],
    ]);

    const refund = await owner.submit(`${attendeePath(id)}/refund`, {
      confirmIdentifier: "Sealed Buyer",
    });
    expect(refund.location).toContain(`${attendeePath(id)}/actions`);
    expect(opened.fake.refunds).toEqual([
      { amount: checkout.amountTotal, paymentIntent: checkout.paymentIntent },
    ]);
    await expectNoBookings(owner, id);
    const detached = await api.del(
      `${PATH}/${cables.id}/listings/${listing.id}`,
      { confirm_identifier: "Quiz Night" },
    );
    expect(detached.body).toEqual({ status: "ok" });
  });
});
