import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { t } from "#i18n";
import { requireValue } from "#shared/required-value.ts";
import { type Answer, expectApiError, expectJson } from "#test/blackbox/api.ts";
import { addDailyRig } from "#test/blackbox/bookings/edit-lines.ts";
import type { App } from "#test/blackbox/driver.ts";
import { activityLogEntries } from "#test/blackbox/record-pages.ts";
import { addBooking, createdId } from "#test/blackbox/seed.ts";
import {
  addBulkItem,
  addItem,
  attach,
  bookTwoDates,
  changeItem,
  itemBody,
  link,
  PATH,
  type StockRoom,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import {
  addPool,
  linkPoolListing,
  POOLS_PATH,
} from "#test/blackbox/stock/pools.ts";
import {
  detailRows,
  reserve,
  stockBooking,
} from "#test/blackbox/stock/reservations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";
import { pageText } from "#test-utils/test-browser/parsing.ts";

const stock = (app: App, id: number) => app.get(`/admin/attendees/${id}/stock`);

const order = async (
  app: App,
  attendeeId: number,
  listingId: number,
  listingName = "Tent",
) => {
  const { booking } = await stockBooking(app, attendeeId, listingName);
  return {
    attendee_id: attendeeId,
    listing_attendee_id: Number(booking),
    listing_id: listingId,
    listing_name: listingName,
    quantity: 1,
  };
};

const change = (
  resource: { id: number; name: string; sku?: string },
  before: number,
  after: number,
  beforeAssigned = 0,
  afterAssigned = 0,
) => ({
  after_assigned: afterAssigned,
  after_required: after,
  before_assigned: beforeAssigned,
  before_required: before,
  resource_id: resource.id,
  resource_kind: resource.sku ? "item" : "pool",
  resource_name: resource.sku
    ? `${resource.sku} — ${resource.name}`
    : resource.name,
});

const confirmation = v.object({
  confirm_impact: v.pipe(v.string(), v.regex(/^[a-f0-9]{64}$/)),
});

const preview = (
  answer: Answer,
  affectedOrders: readonly unknown[],
  message = "stock.impact.required",
) => {
  const { confirm_impact } = expectJson(answer, 409, confirmation);
  expect(answer.body).toEqual({
    affected_orders: affectedOrders,
    code: "impact_confirmation_required",
    confirm_impact,
    error: t(message),
  });
  return { confirm_impact };
};

const target = async (room: StockRoom, kind: "item" | "pool" | "kit") => {
  const { api, listing } = room;
  const resource =
    kind === "pool" ? await addPool(api, "Lights") : await addBulkItem(room);
  if (kind === "kit") {
    const parent = await addItem(api, itemBody(room));
    await link(api, listing.id, parent, 1);
    return {
      child: resource.id,
      collection: `${PATH}/${parent.id}/accessories`,
      create: { accessory_item_id: resource.id, required_in_kit: true },
      identifier: resource.name,
      resource,
      row: { packed_inside_parent: false, parent_item_id: parent.id },
    };
  }
  const pool = kind === "pool";
  return {
    child: listing.id,
    collection: `${pool ? POOLS_PATH : PATH}/${resource.id}/listings`,
    create: { listing_id: listing.id },
    identifier: "Tent",
    resource,
    row: { [pool ? "pool_id" : "stock_item_id"]: resource.id },
  };
};

describeWithEnv("stock changes after a booking", { db: true }, () => {
  for (const kind of ["item", "pool", "kit"] as const) {
    it(`requires a fresh preview for each ${kind} link write and keeps the name check`, async () => {
      const room = await stockRoom();
      const { api, app, listing } = room;
      const spec = await target(room, kind);
      const { collection, create, resource } = spec;
      const member = `${collection}/${spec.child}`;
      const id = await addBooking(api, listing, { name: "Private buyer" });
      const booking = await order(app, id, listing.id);
      const noun = kind === "kit" ? "accessory" : "listing";
      const rows = kind === "kit" ? "accessories" : "listings";
      const read = async () => (await api.get(collection)).body;
      const saved = (quantity_required: number) => ({
        ...create,
        ...spec.row,
        quantity_required,
      });
      const review = async (
        before: number,
        after: number,
        send: () => Promise<Answer>,
        message?: string,
      ) => {
        const log = await activityLogEntries(app);
        const changes = [change(resource, before, after)];
        const token = preview(await send(), [{ ...booking, changes }], message);
        expect(await read()).toMatchObject({
          [rows]: before ? [saved(before)] : [],
        });
        expect(await activityLogEntries(app)).toEqual(log);
        return token;
      };

      const first = { ...create, quantity_required: 2 };
      const bad = { confirm_impact: 1 };
      const invalid = await api.post(collection, { ...first, ...bad });
      expect(invalid.status).toBe(400);
      const add = await review(0, 2, () => api.post(collection, first));
      expect(await api.post(collection, { ...first, ...add })).toEqual({
        body: { [noun]: saved(2) },
        status: 201,
      });
      const quantity = { quantity_required: 4 };
      expect((await api.put(member, { ...quantity, ...bad })).status).toBe(400);
      const edit = await review(
        2,
        4,
        () => api.put(member, { ...quantity, ...add }),
        "stock.impact.changed",
      );
      expect(await api.put(member, { ...quantity, ...edit })).toEqual({
        body: { [noun]: saved(4) },
        status: 200,
      });
      const name = { confirm_identifier: spec.identifier };
      expectApiError(
        await api.del(member, { ...name, ...bad }),
        400,
        "confirm_impact must be text",
      );
      const remove = await review(4, 0, () => api.del(member, name));
      for (const confirm_identifier of [undefined, "Another name"]) {
        const denied = await api.del(member, { ...remove, confirm_identifier });
        expect(denied.status).toBe(400);
      }
      expect(await read()).toMatchObject({ [rows]: [saved(4)] });
      expect(await api.del(member, { ...name, ...remove })).toEqual({
        body: { status: "ok" },
        status: 200,
      });
      expect(await read()).toMatchObject({ [rows]: [] });
    });
  }

  it("refreshes the review when another buyer books and keeps two lines of one order distinct", async () => {
    const room = await stockRoom();
    const { api, app } = room;
    const { id: listingId } = await addDailyRig(api, "Stage");
    const item = await addBulkItem(room);
    const attendee = await bookTwoDates(api, listingId);
    const bookings = pageRoot(await stock(app, attendee)).querySelectorAll(
      "section[data-booking-id]",
    );
    const affected = Array.from(bookings, (section) => {
      const count = pageText(section).includes("2 Jan 27") ? 2 : 3;
      return {
        attendee_id: attendee,
        changes: [change(item, 0, 4 * count)],
        listing_attendee_id: Number(section.getAttribute("data-booking-id")),
        listing_id: listingId,
        listing_name: "Stage",
        quantity: count,
      };
    });
    expect(affected.map(({ quantity }) => quantity).toSorted()).toEqual([2, 3]);
    const path = `${PATH}/${item.id}/listings`;
    const send = (token?: { confirm_impact: string }) =>
      api.post(path, { listing_id: listingId, quantity_required: 4, ...token });
    const original = preview(await send(), affected);
    const newcomer = await createdId(api, "/api/admin/attendees", "attendee", {
      lines: [{ date: "2027-01-06", durationDays: 1, listingId, quantity: 1 }],
      name: "Robin",
    });
    const next = await order(app, newcomer, listingId, "Stage");
    const fresh = preview(
      await send(original),
      [...affected, { ...next, changes: [change(item, 0, 4)] }],
      "stock.impact.changed",
    );
    expect(fresh).not.toEqual(original);
    expect((await api.get(path)).body).toEqual({ listings: [] });
    expect((await send(fresh)).status).toBe(201);
    expect(detailRows(await stock(app, attendee)).toSorted()).toEqual([
      [item.name, item.sku, "12", "0", "12"],
      [item.name, item.sku, "8", "0", "8"],
    ]);
  });

  it("commits only one of two concurrent edits that both assume the same starting count", async () => {
    const room = await stockRoom();
    const { api, app, listing } = room;
    const item = await addBulkItem(room);
    await link(api, listing.id, item, 2);
    const id = await addBooking(api, listing, { name: "Lee" });
    const booking = await order(app, id, listing.id);
    const path = `${PATH}/${item.id}/listings/${listing.id}`;
    const review = (
      answer: Answer,
      from: number,
      to: number,
      message?: string,
    ) =>
      preview(
        answer,
        [{ ...booking, changes: [change(item, from, to)] }],
        message,
      );
    const prepare = async (count: number) => {
      const fields = { quantity_required: count };
      const token = review(await api.put(path, fields), 2, count);
      return async () => ({
        answer: await api.put(path, { ...fields, ...token }),
        count,
      });
    };
    const left = await prepare(3);
    const right = await prepare(5);
    const results = await Promise.all([left(), right()]);
    const byStatus = (status: number) =>
      requireValue(
        results.find(({ answer }) => answer.status === status),
        `No edit answered ${status}`,
      );
    const winner = byStatus(200);
    const loser = byStatus(409);
    review(loser.answer, winner.count, loser.count, "stock.impact.changed");
    expect(detailRows(await stock(app, id))).toEqual([
      [item.name, item.sku, String(winner.count), "0", String(winner.count)],
    ]);
    const edits = (await activityLogEntries(app)).filter((line) =>
      line.includes("updated listing 'Tent'"),
    );
    expect(edits).toEqual(["Stock item 'XLR Cables' updated listing 'Tent'"]);
  });

  it("moves reserved units from pools to kit parts only on their own booking", async () => {
    const room = await stockRoom();
    const { api, app, listing } = room;
    const sound = await addPool(api, "Sound");
    const lights = await addPool(api, "Lights");
    const part = (sku: string, name: string, pool_id: number | null) =>
      addBulkItem(room, { name, pool_id, sku });
    const speaker = await part("SPK", "Speakers", sound.id);
    const lamp = await part("LAMP", "Lamps", lights.id);
    const cable = await part("CBL", "Cables", null);
    const kit = await addItem(api, itemBody(room));
    await attach(api, speaker, cable, 1);
    await attach(api, kit, lamp, 1);
    await attach(api, kit, speaker, 2);
    await linkPoolListing(api, sound.id, listing.id);
    await linkPoolListing(api, lights.id, listing.id);
    const id = await addBooking(api, listing, { name: "Crew" });
    const other = await addBooking(api, listing, { name: "Guest" });
    await reserve(app, id, speaker.sku);
    await reserve(app, id, lamp.sku);
    const crew = await order(app, id, listing.id);
    const guest = await order(app, other, listing.id);
    const changes = [
      change(speaker, 0, 2, 0, 1),
      change(lamp, 0, 1, 0, 1),
      change(cable, 1, 2),
      change(kit, 0, 1),
      change(sound, 1, 1, 1, 0),
      change(lights, 1, 1, 1, 0),
    ];
    const path = `${PATH}/${kit.id}/listings`;
    const fields = { listing_id: listing.id, quantity_required: 1 };
    const token = preview(await api.post(path, fields), [
      { ...crew, changes },
      {
        ...guest,
        changes: [
          change(speaker, 0, 2),
          change(lamp, 0, 1),
          change(cable, 0, 2),
          change(kit, 0, 1),
        ],
      },
    ]);
    expect((await api.post(path, { ...fields, ...token })).status).toBe(201);
  });

  it("adds shared kit paths before the direct minimum and reports only the needs that change", async () => {
    const room = await stockRoom();
    const { api, app, listing } = room;
    const kit = await addItem(api, itemBody(room));
    const bag = await addBulkItem(room, { name: "Bag", sku: "BAG" });
    const cable = await addBulkItem(room, { name: "Cable" });
    const tie = await addBulkItem(room, { name: "Tie", sku: "TIE" });
    await link(api, listing.id, kit, 1);
    await link(api, listing.id, cable, 6);
    await attach(api, kit, bag, 2);
    await attach(api, kit, cable, 1);
    await attach(api, cable, tie, 3);
    const id = await addBooking(api, listing, { name: "Lee" });
    const booking = await order(app, id, listing.id);
    await attach(api, bag, cable, 2);
    const path = `${PATH}/${bag.id}/accessories/${cable.id}`;
    const fields = { quantity_required: 4 };
    const changes = [change(cable, 6, 9), change(tie, 18, 27)];
    const review = preview(await api.put(path, fields), [
      { ...booking, changes },
    ]);
    expect((await api.put(path, { ...fields, ...review })).status).toBe(200);
    const optional = { required_in_kit: false };
    const remove = preview(await api.put(path, optional), [
      {
        ...booking,
        changes: [change(cable, 9, 6), change(tie, 27, 18)],
      },
    ]);
    expect((await api.put(path, { ...optional, ...remove })).status).toBe(200);
    expect((await api.put(path, { quantity_required: 7 })).status).toBe(200);
    expect(detailRows(await stock(app, id)).toSorted()).toEqual([
      [bag.name, bag.sku, "2", "0", "2"],
      [cable.name, cable.sku, "6", "0", "6"],
      [kit.name, kit.sku, "1", "0", "1"],
      [tie.name, tie.sku, "18", "0", "18"],
    ]);
  });

  it("keeps pool membership, optional parts and unchanged counts outside the review", async () => {
    const room = await stockRoom();
    const { api, app, listing } = room;
    const pool = await addPool(api, "Audio");
    const kit = await addItem(api, itemBody(room));
    const spare = await addBulkItem(room);
    await linkPoolListing(api, pool.id, listing.id, 3);
    await link(api, listing.id, kit, 1);
    const id = await addBooking(api, listing, { name: "Jo" });
    const joined = await changeItem(api, spare.id, {
      pool_id: pool.id,
      revision: spare.revision,
    });
    expect(joined.body).toMatchObject({ item: { pool_id: pool.id } });
    await attach(api, kit, spare, 8, false);
    const unchanged = await api.put(
      `${POOLS_PATH}/${pool.id}/listings/${listing.id}`,
      { quantity_required: 3 },
    );
    expect(unchanged.status).toBe(200);
    expect(detailRows(await stock(app, id))).toEqual([
      [kit.name, kit.sku, "1", "0", "1"],
      [pool.name, "3", "0", "3"],
    ]);
  });
});
