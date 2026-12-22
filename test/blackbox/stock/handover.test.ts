import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { recordFacts } from "#test/blackbox/record-pages.ts";
import { addBooking } from "#test/blackbox/seed.ts";
import { followed, READ_ONLY_ENV } from "#test/blackbox/settings.ts";
import {
  checkOut,
  handoverForm,
  returnUnit,
} from "#test/blackbox/stock/handover.ts";
import {
  addBulkItem,
  addItem,
  changeItem,
  historyOf,
  itemBody,
  LIST,
  listedItems,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import {
  addLocation,
  changeLocation,
  listed,
  moveLocation,
} from "#test/blackbox/stock/locations.ts";
import {
  cancelForm,
  reserve,
  stockBooking,
  unitBooking,
} from "#test/blackbox/stock/reservations.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withStockMovementFault } from "#test-utils/db-fault.ts";
import { withEnv } from "#test-utils/env.ts";
import { pageText } from "#test-utils/test-browser/parsing.ts";

const reservedUnit = async () => {
  const room = await unitBooking();
  await reserve(room.app, room.id, room.unit.sku);
  return room;
};

describeWithEnv("Booking handover", { db: true, triggers: true }, () => {
  it("checks out once, refuses cancellation and records a return to another bin once", async () => {
    const { app, api, unit, id } = await reservedUnit();
    const other = await addLocation(api, ["bin", "B2"]);
    const { path, fields } = await handoverForm(app, id, unit.sku);
    const cancel = await cancelForm(app, id, unit.sku);
    const send = () => app.postRaw(path, fields);
    const out = await followed(app, await send());
    expectIncludesAll(pageText(out), [
      "Tent one checked out.",
      "Checked out",
      "Return bin",
    ]);
    expect(out.html).not.toContain("Cancel reservation");
    expect((await send()).status).toBe(409);
    expect(
      (await app.postRaw(path, { ...cancel.fields, revision: "2" })).status,
    ).toBe(409);
    expect(recordFacts(await app.get(`${LIST}/${unit.id}`))).toMatchObject({
      "On hand": "0",
      Status: "Checked out",
    });
    const back = await handoverForm(app, id, unit.sku, other.id);
    const giveBack = () => app.postRaw(path, back.fields);
    const returned = await followed(app, await giveBack());
    expect(pageText(returned)).toContain("Tent one returned to B2.");
    expect((await giveBack()).status).toBe(409);
    expect(await listedItems(api)).toEqual([
      { ...unit, location_id: other.id, revision: unit.revision + 3 },
    ]);
    expect(await historyOf(app, unit.id)).toEqual([
      ["Moved", "B1", "B2"],
      ["Status changed", "Checked out", "Available"],
      ["Status changed", "Available", "Checked out"],
      ["Added", "—", "B1"],
    ]);
  });

  it("rechecks the bin and offers no return until staff reopen it", async () => {
    const { app, api, unit, id, bin } = await reservedUnit();
    await followed(app, await checkOut(app, id, unit.sku));
    const { path, fields } = await handoverForm(app, id, unit.sku, bin.id);
    await moveLocation(api, bin.id, "mark_full", bin.revision);
    const refused = await app.postRaw(path, fields);
    expect(refused.status).toBe(409);
    expect(pageText(refused)).toContain(
      "No bins are in use. Add a bin before you return this item.",
    );
    expect(refused.html).not.toContain('name="destination"');
  });

  it("keeps the loan and its history if the move cannot be recorded", async () => {
    const { app, api, unit, id } = await reservedUnit();
    const bin = await addLocation(api, ["bin", "B2"]);
    await followed(app, await checkOut(app, id, unit.sku));
    const { path, fields } = await handoverForm(app, id, unit.sku, bin.id);
    const before = await historyOf(app, unit.id);
    const send = () => app.postRaw(path, fields);
    await expect(withStockMovementFault("move")(send)).rejects.toThrow(
      "stock movement write refused",
    );
    expect(await historyOf(app, unit.id)).toEqual(before);
    expect((await send()).status).toBe(302);
  });

  it("keeps the item out when the return bin is invalid or its parent changes", async () => {
    const { app, api, id, unit } = await reservedUnit();
    const parent = await addLocation(api, ["site", "STORE"]);
    const bin = await addLocation(api, ["bin", "BLUE", parent.path]);
    await followed(app, await checkOut(app, id, unit.sku));
    const { path, fields } = await handoverForm(app, id, unit.sku, bin.id);
    const send = (destination: string) =>
      app.postRaw(path, { ...fields, destination });
    for (const bad of ["", "{}", "[0]", '[1,"B1",2]'])
      expect((await send(bad)).status).toBe(400);
    expect((await send(JSON.stringify([parent.id, parent.path]))).status).toBe(
      409,
    );
    expect((await send(JSON.stringify([999, "Gone"]))).status).toBe(409);
    expect(
      (
        await changeLocation(api, parent.id, {
          code: "OTHER",
          revision: parent.revision,
        })
      ).status,
    ).toBe(200);
    const refused = await app.postRaw(path, fields);
    expect(refused.status).toBe(409);
    expect(pageText(refused)).toContain("OTHER/BLUE");
    expect((await listedItems(api))[0]).toMatchObject({
      location_id: unit.location_id,
      status: "checked_out",
    });
    const page = await followed(
      app,
      await returnUnit(app, id, unit.sku, bin.id),
    );
    expect(pageText(page)).toContain("Tent one returned to OTHER/BLUE.");
  });

  it("reports the bin and parent limits after the return, without counting an unknown weight", async () => {
    const room = await stockRoom();
    const { app, api, listing } = room;
    const depot = await addLocation(api, ["site", "WH"], {
      max_weight_g: 2000,
    });
    const shelf = await addLocation(api, ["bin", "BOX", depot.path], {
      max_weight_g: 1500,
    });
    await addItem(
      api,
      itemBody(room, { location_id: shelf.id, name: "Spare", sku: "T2" }),
    );
    const unit = await addItem(api, itemBody(room, { weight_g: 2100 }));
    const id = await addBooking(api, listing, { name: "Alison" });
    await reserve(app, id, unit.sku);
    await followed(app, await checkOut(app, id, unit.sku));
    const page = await followed(
      app,
      await returnUnit(app, id, unit.sku, shelf.id),
    );
    expectIncludesAll(pageText(page), [
      "Tent one returned to WH/BOX.",
      "Warning: Over the limit: WH/BOX, WH.",
    ]);
    for (const location of (await listed(api)).filter(
      (row) => row.id === depot.id || row.id === shelf.id,
    )) {
      expect(location.capacity.weight_g).toMatchObject({
        overloaded: true,
        used: 2100,
      });
    }
  });

  it("refuses a different order, stale details and a handover of a batch", async () => {
    const room = await reservedUnit();
    const { app, api, id, unit, listing } = room;
    const { path, fields } = await handoverForm(app, id, unit.sku);
    const other = await addBooking(api, listing, { name: "Other customer" });
    const { base } = await stockBooking(app, other);
    expect((await app.postRaw(base, fields)).status).toBe(409);
    expect((await app.postRaw(path, { ...fields, revision: "9" })).status).toBe(
      409,
    );
    const [saved] = await listedItems(api);
    expect(
      (
        await changeItem(api, unit.id, {
          name: "New tent",
          revision: saved!.revision,
        })
      ).status,
    ).toBe(200);
    expect((await app.postRaw(path, fields)).status).toBe(409);
    const cables = await addBulkItem(room);
    await reserve(app, id, cables.sku);
    const batch = await cancelForm(app, id, cables.sku);
    expect(
      (
        await app.postRaw(path, {
          ...batch.fields,
          action: "check_out",
          itemRevision: "2",
        })
      ).status,
    ).toBe(409);
    using _mode = withEnv(READ_ONLY_ENV);
    const read = await app.get(path);
    expect(pageText(read)).not.toContain("Check out");
    expect((await app.postRaw(path, fields)).location).toBe("/read-only");
  });
});
