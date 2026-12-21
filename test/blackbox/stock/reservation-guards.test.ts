import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { sql } from "#db/sql.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  deliverPayment,
  useCardShop,
} from "#test/blackbox/bookings/card-shop.ts";
import { attendeeIds } from "#test/blackbox/bookings/discos.ts";
import {
  addDailyRig,
  editLineIndexFor,
  qtyOf,
} from "#test/blackbox/bookings/edit-lines.ts";
import {
  addBooking,
  addListing,
  createdId,
  type SeededListing,
} from "#test/blackbox/seed.ts";
import {
  followed,
  formToken,
  refusedPage,
  toggleFeature,
} from "#test/blackbox/settings.ts";
import {
  addItem,
  itemBody,
  link,
  PATH,
  type StockRoom,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { addLocation } from "#test/blackbox/stock/locations.ts";
import {
  cancelReservation,
  reserve,
  reserveForm,
} from "#test/blackbox/stock/reservations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { rawDbClient } from "#test-utils/raw-db.ts";
import { testWithSetting } from "#test-utils/settings.ts";

const problem = "Cancel the stock reservation";
const attendeeApi = "/api/admin/attendees";
const feature = "/admin/features/warehouse";

const linkedUnit = async (
  room: Pick<StockRoom, "api" | "bin">,
  listing: SeededListing,
) => {
  const item = await addItem(room.api, itemBody(room));
  await link(room.api, listing.id, item, 1);
  return item;
};

const reservationRows = async () =>
  (await rawDbClient().execute(sql`SELECT status FROM stock_allocations`)).rows;

describeWithEnv("changes to orders with reserved stock", { db: true }, () => {
  const { checkedOut } = useCardShop();

  it("keeps the line on a positive edit and rejects removal, replacement and no quantity", async () => {
    const room = await stockRoom();
    const { api, app, listing } = room;
    const show = await addListing(api, {
      max_attendees: 8,
      max_quantity: 4,
      name: "Festival",
    });
    const item = await linkedUnit(room, show);
    const id = await addBooking(api, show, { name: "Jo" });
    const order = `/admin/attendees/${id}`;
    const edit = await app.get(`${order}/edit`);
    const index = editLineIndexFor(edit.html, show.id);
    const update = (listingId: number, quantity: number) =>
      api.put(`${attendeeApi}/${id}`, { lines: [{ listingId, quantity }] });
    await reserve(app, id, item.sku);
    const zero = await app.submitPage(edit, order, {
      [`noqty${index}`]: "1",
      [`qty${index}`]: "0",
    });
    expect(zero.status).toBe(409);
    expect(zero.html).toContain(problem);
    expect((await update(show.id, 2)).status).toBe(200);
    expect(await update(listing.id, 1)).toMatchObject({
      body: { error: expect.stringContaining(problem) },
      status: 409,
    });
    expect(qtyOf((await app.get(`${order}/edit`)).html, show.id)).toBe("2");
    await cancelReservation(app, id, item.sku);
    expect((await update(listing.id, 1)).status).toBe(200);
    expect(await reservationRows()).toEqual([]);
  });

  it("protects both sides of a merge, deletion and a stale Warehouse switch", async () => {
    const room = await stockRoom();
    const { api, app, listing } = room;
    const item = await linkedUnit(room, listing);
    const target = await addBooking(api, listing, { name: "Jo" });
    const source = await createdId(api, attendeeApi, "attendee", {
      lines: [{ listingId: listing.id, quantity: 1 }],
      name: "Lee",
      ticketToken: "token-Lee",
    });
    const path = `/admin/attendees/${target}`;
    const actions = `${path}/actions?token=token-Lee`;
    const merge = await app.get(actions);
    const removal = await app.get(`${path}/delete`);
    const switchPage = await app.get(feature);
    await reserve(app, target, item.sku);
    const refused = await app.submitPage(merge, `${path}/merge`, {
      [`booking${listing.id}:null:0:0`]: "take_source",
    });
    expect(refusedPage(refused, 409).html).toContain(problem);
    const deleted = await app.submitPage(removal, `${path}/delete`, {
      confirmIdentifier: "Jo",
    });
    expect(refusedPage(deleted, 409).html).toContain(problem);
    const disable = await app.submitPage(switchPage, feature, {
      enabled: "false",
    });
    expect(refusedPage(disable, 409).html).toContain(
      "Cancel all stock reservations",
    );
    expect((await api.get(`${PATH}/${item.id}`)).status).toBe(200);
    await cancelReservation(app, target, item.sku);
    await reserve(app, source, item.sku);
    expect((await app.get(actions)).html).toContain(problem);
    await cancelReservation(app, source, item.sku);
    const merged = await app.submit(
      actions,
      {
        [`booking${listing.id}:null:0:0`]: "take_source",
      },
      `${path}/merge`,
    );
    expect((await followed(app, merged)).html).toContain("Merged Lee into Jo");
    expect(await reservationRows()).toEqual([]);
    await app.submit(feature, { enabled: "false" });
    expect((await api.get(`${PATH}/${item.id}`)).status).toBe(403);
  });

  testWithSetting(
    "allows changes of time on one site day and refuses a move across midnight",
    { timezone: "America/New_York" },
    async () => {
      using _clock = new FakeTime("2027-01-01T12:00:00Z");
      const room = await stockRoom();
      const { api, app } = room;
      const show = await addListing(api, {
        date: "2027-01-04T04:00:00Z",
        max_attendees: 5,
        name: "Evening show",
      });
      const item = await linkedUnit(room, show);
      const id = await addBooking(api, show, { name: "Kim" });
      await reserve(app, id, item.sku);
      const path = `/api/admin/listings/${show.id}`;
      const change = (date: string) => api.put(path, { date });
      expect((await change("2027-01-03T22:00:00Z")).status).toBe(200);
      const before = await api.get(path);
      expect((await change("2027-01-04T05:00:00Z")).body).toEqual({
        error: expect.stringContaining(problem),
      });
      expect(await api.get(path)).toEqual(before);
      await cancelReservation(app, id, item.sku);
      expect((await change("2027-01-04T05:00:00Z")).status).toBe(200);
    },
  );

  it("blocks a confirmed switch to daily after the owner opened the form", async () => {
    using _clock = new FakeTime("2027-01-01T12:00:00Z");
    const room = await stockRoom();
    const { app, api, listing } = room;
    const item = await linkedUnit(room, listing);
    const id = await addBooking(api, listing, { name: "Lou" });
    const path = `/admin/listing/${listing.id}/edit`;
    const assign = await app.submit(path, { listingType: "daily" });
    expect(assign.html).toContain("assignUndatedTo");
    await reserve(app, id, item.sku);
    const confirm = () =>
      app.submitPage(assign, path, { assignUndatedTo: "2027-01-05" });
    expect((await confirm()).html).toContain(problem);
    expect(
      (await api.get(`/api/admin/listings/${listing.id}`)).body,
    ).toMatchObject({
      listing: { listing_type: "standard" },
    });
    await cancelReservation(app, id, item.sku);
    expect((await confirm()).status).toBe(303);
  });

  it("protects both ends of the stay but not the maximum days to choose", async () => {
    using _clock = new FakeTime("2027-01-01T12:00:00Z");
    const room = await stockRoom();
    const { app, api } = room;
    const rig = await addDailyRig(api, "Rig");
    const item = await linkedUnit(room, rig);
    const id = await createdId(api, attendeeApi, "attendee", {
      lines: [
        { date: "2027-01-06", durationDays: 2, listingId: rig.id, quantity: 1 },
      ],
      name: "Jan",
    });
    await reserve(app, id, item.sku);
    const order = `/admin/attendees/${id}`;
    const move = await app.submit(
      `${order}/edit`,
      { startDate: "2027-01-07" },
      order,
    );
    expect(move.html).toContain(problem);
    const listing = `/api/admin/listings/${rig.id}`;
    expect((await api.put(listing, { duration_days: 4 })).status).toBe(200);
    const before = await api.get(listing);
    const fixed = await api.put(listing, { customisable_days: false });
    expect(fixed.body).toEqual({ error: expect.stringContaining(problem) });
    expect(await api.get(listing)).toEqual(before);
    await cancelReservation(app, id, item.sku);
    expect((await api.put(listing, { customisable_days: false })).status).toBe(
      200,
    );
  });

  it("stops a refund before Stripe and stops a reservation during a refund", async () => {
    const { checkout, opened } = await checkedOut();
    const { api, fake, listing, owner } = opened;
    await toggleFeature(owner, await formToken(owner), "warehouse", true);
    const bin = await addLocation(api, ["bin", "Stage"]);
    const item = await linkedUnit({ api, bin }, listing);
    expect((await deliverPayment(opened, checkout)).status).toBe(200);
    const [buyer] = await attendeeIds(api, listing);
    const id = requireValue(buyer, "Missing paid booking");
    const refund = () =>
      owner.submit(`/admin/attendees/${id}/refund`, {
        confirmIdentifier: "Sealed Buyer",
      });
    await reserve(owner, id, item.sku);
    expect((await refund()).html).toContain(problem);
    expect(fake.refunds).toEqual([]);
    await cancelReservation(owner, id, item.sku);
    const { path, fields } = await reserveForm(owner, id, item.sku);
    const paused = fake.pauseNextRefund();
    const submit = refund();
    await paused.reached;
    try {
      expect((await owner.postRaw(path, fields)).status).toBe(409);
    } finally {
      paused.release();
      await submit;
    }
    expect(fake.refunds).toEqual([
      { amount: checkout.amountTotal, paymentIntent: checkout.paymentIntent },
    ]);
    expect(await reservationRows()).toMatchObject([{ status: "cancelled" }]);
  });
});
