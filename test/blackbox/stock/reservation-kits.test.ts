import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { activityLogEntries } from "#test/blackbox/record-pages.ts";
import { addBooking } from "#test/blackbox/seed.ts";
import { placeHold } from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  addItem,
  attach,
  changeItem,
  errorOf,
  itemBody,
  itemRefusal,
  link,
  listedItems,
  PATH,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import {
  addPool,
  linkPoolListing,
  POOLS_PATH,
} from "#test/blackbox/stock/pools.ts";
import {
  cancelReservation,
  needRows,
  packingRows,
  pressStock,
  RESULTS,
  reserve,
  reserveForm,
  stockBooking,
} from "#test/blackbox/stock/reservations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { pageRegion } from "#test-utils/test-browser/parsing.ts";

const rig = async () => {
  const room = await stockRoom();
  const { api, app, listing } = room;
  const lamp = await addBulkItem(room, {
    name: "Lamps",
    quantity: 4,
    sku: "LAMP",
  });
  const stand = await addBulkItem(room, { name: "Stands", sku: "STAND" });
  const lead = await addBulkItem(room, { quantity: 6 });
  const spare = await addItem(api, itemBody(room));
  await attach(api, lamp, stand, 2);
  await attach(api, lamp, lead, 1);
  await attach(api, stand, lead, 1);
  await attach(api, lamp, spare, 1, false);
  await link(api, listing.id, lamp, 3);
  const id = await addBooking(api, listing, { name: "Crew" });
  const request = async () => {
    const { fields, path } = await reserveForm(app, id, lamp.sku);
    return (quantity: string, includeKit = "1") =>
      app.postRaw(path, { ...fields, includeKit, quantity });
  };
  const rows = async () => packingRows((await stockBooking(app, id)).section);
  return { ...room, id, lamp, lead, request, rows, stand };
};

describeWithEnv("reserve the required parts of a kit", { db: true }, () => {
  it("counts shared parts once per path, ignores optional stock and releases one claim", async () => {
    const { api, app, id, request, rows, lead, stand } = await rig();
    const send = await request();
    for (const invalid of ["0", "-1", "1.5", "1000001"]) {
      expect((await send(invalid)).status).toBe(400);
    }
    expect((await send("1", "on")).status).toBe(400);
    expect((await send("3")).status).toBe(409);
    expect((await send("2")).status).toBe(302);
    expect((await send("1")).status).toBe(409);
    const saved = await rows();
    expect(
      saved
        .map(({ name, sku, needed, reserved, gap }) => [
          name,
          sku,
          needed,
          reserved,
          gap,
        ])
        .toSorted(),
    ).toEqual([
      ["Lamps", "LAMP", "3", "2", "1"],
      ["Stands", "STAND", "6", "4", "2"],
      ["XLR Cables", "CBL-XLR", "9", "6", "3"],
    ]);
    for (const row of saved) {
      expect(row.actions).toContain("Check out Cancel reservation");
    }
    expect(
      errorOf(
        await api.put(`${PATH}/${stand.id}/accessories/${lead.id}`, {
          quantity_required: 2,
        }),
      ),
    ).toEqual(itemRefusal("has_reservation"));
    await cancelReservation(app, id, lead.sku);
    const after = await rows();
    expect(after.find((row) => row.sku === lead.sku)).toMatchObject({
      gap: "9",
      name: "XLR Cables",
      needed: "9",
      reserved: "0",
    });
    expect(after.find((row) => row.sku === "LAMP")).toMatchObject({
      gap: "1",
      name: "Lamps",
      needed: "3",
      reserved: "2",
    });
  });

  it("refuses a changed child and a short cable without any row, revision or history change", async () => {
    const { api, app, lead, request, rows } = await rig();
    const old = await request();
    expect(
      (
        await changeItem(api, lead.id, {
          name: "New leads",
          revision: lead.revision,
        })
      ).status,
    ).toBe(200);
    expect((await old("1")).status).toBe(409);
    const send = await request();
    await placeHold(
      api,
      { ...lead, revision: lead.revision + 1 },
      "Crew",
      undefined,
      4,
    );
    const items = await listedItems(api);
    const log = await activityLogEntries(app);
    expect((await send("1")).status).toBe(409);
    expect((await (await request())("1")).status).toBe(409);
    expect(await listedItems(api)).toEqual(items);
    expect(await activityLogEntries(app)).toEqual(log);
    expect((await rows()).map((row) => row.reserved)).toEqual(["0", "0", "0"]);
  });

  it("gives the final cables to either a kit or another booking, never both", async () => {
    const { api, app, listing, request, rows, lead } = await rig();
    const other = await addBooking(api, listing, { name: "Other" });
    const send = await request();
    const { path, fields } = await reserveForm(app, other, lead.sku);
    const [kit, choice] = await Promise.all([
      send("2"),
      app.postRaw(path, { ...fields, quantity: "1" }),
    ]);
    expect([kit.status, choice.status].toSorted()).toEqual([302, 409]);
    expect(
      (await rows()).filter(({ actions }) =>
        actions.includes("Check out Cancel reservation"),
      ),
    ).toHaveLength(kit.status === 302 ? 3 : 0);
  });

  it("credits a pool choice once and leaves the missing part visible beside an extra", async () => {
    const room = await stockRoom();
    const { api, app, listing } = room;
    const pool = await addPool(api, "Sound");
    const pa = await addItem(
      api,
      itemBody(room, { pool_id: pool.id, sku: "PA" }),
    );
    const leads = await addBulkItem(room);
    const extra = await addItem(api, itemBody(room, { sku: "OTHER" }));
    await attach(api, pa, leads, 2);
    await linkPoolListing(api, pool.id, listing.id, 2);
    const id = await addBooking(api, listing, { name: "Sam" });
    await reserve(app, id, pa.sku);
    await reserve(app, id, extra.sku);
    const { base, booking, section } = await stockBooking(app, id);
    expect(needRows(section)).toEqual([
      [leads.name, leads.sku, "2", "0", "2"],
      ["Sound", "2", "1", "1"],
    ]);
    const panel = pageRegion(section, RESULTS, "Sound");
    const claim = { actions: "Check out Cancel reservation", reserved: "1" };
    const pooled = {
      ...claim,
      extra: "",
      free: "0",
      gap: "1",
      location: "B1",
      name: pa.name,
      needed: "0",
      sku: pa.sku,
      status: "Reserved",
    };
    const spare = {
      ...claim,
      extra: "1",
      name: extra.name,
      needed: "0",
      sku: extra.sku,
    };
    expect(packingRows(panel)).toMatchObject([
      {
        actions: "Quantity (max 12) Reserve Check out now",
        free: "12",
        gap: "2",
        location: "B1",
        reserved: "0",
        sku: leads.sku,
        status: "",
      },
      pooled,
      spare,
    ]);
    const saved = await pressStock(
      app,
      panel,
      leads.sku,
      "Reserve",
      `${base}?booking=${booking}`,
    );
    expect(needRows(saved.page)).toEqual([
      [leads.name, leads.sku, "2", "2", "0"],
      ["Sound", "2", "1", "1"],
    ]);
    expect(packingRows(saved.panel)).toMatchObject([
      { actions: claim.actions, reserved: "2", sku: leads.sku },
      pooled,
      spare,
    ]);
    const removed = await api.del(
      `${POOLS_PATH}/${pool.id}/listings/${listing.id}`,
      { confirm_identifier: "Tent" },
    );
    expect(errorOf(removed)).toEqual(itemRefusal("has_reservation"));
  });
});
