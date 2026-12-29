import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  expectBoxes,
  recordFacts,
  selectChoices,
} from "#test/blackbox/record-pages.ts";
import { addBooking } from "#test/blackbox/seed.ts";
import {
  checkOut,
  directCheckout,
  returnUnit,
} from "#test/blackbox/stock/handover.ts";
import { placeHold } from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  addItem,
  attach,
  itemBody,
  LIST,
  link,
  PATH,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { addLocation, listed } from "#test/blackbox/stock/locations.ts";
import { reserveForm } from "#test/blackbox/stock/reservations.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const cables = async () => {
  const room = await stockRoom();
  const { api, listing } = room;
  const batch = await addBulkItem(room, { quantity: 5, weight_g: 100 });
  await link(api, listing.id, batch, 3);
  const book = (name: string) => addBooking(api, listing, { name });
  const inspect = (id: number) =>
    api.get(`/api/admin/warehouse/inspect?kind=stock_item&id=${id}`);
  return { ...room, batch, book, inspect };
};

describeWithEnv("warehouse > stock on hand", { db: true }, () => {
  it("counts only the cables in the bin but keeps the batch total on Edit and the normal list", async () => {
    const { api, app, bin, batch, book, inspect } = await cables();
    const { id, sku } = batch;
    const second = await addLocation(api, ["bin", "B2"]);
    const first = await book("Ali");
    const last = await book("Dee");
    const page = `${LIST}/${id}`;
    const filter = `?location_id=${bin.id}&quantity=on_hand`;
    const inBin = () =>
      api.get(`/api/admin/warehouse/inspect?kind=stock_location&id=${bin.id}`);
    expect((await directCheckout(app, first, sku, 3)).status).toBe(302);
    const capacity = {
      item_count: 1,
      total_quantity: 2,
      weight_g: { used: 200 },
    };
    expect(await listed(api)).toMatchObject([{ capacity }, { id: second.id }]);
    expect((await inBin()).body).toMatchObject({
      capacity,
      expected_items: [{ quantity: 2, sku, total_quantity: 5 }],
    });
    const item = { quantity: 5, sku, status: "available" };
    expect((await inspect(id)).body).toMatchObject({
      allowed_events: [],
      item,
      on_hand_quantity: 2,
    });
    expect((await api.get(PATH + filter)).body).toMatchObject({
      "stock-items": [{ quantity: 2, sku }],
      summary: { item_count: 1, total_quantity: 2, weight_g: { total: 200 } },
    });
    expectIncludesAll((await app.get(LIST + filter)).html, [
      `<td>${sku}</td>`,
      "<td>2</td>",
    ]);
    const overview = await app.get(page);
    expect(recordFacts(overview)).toMatchObject({
      "On hand": "2",
      "Total stock": "5",
    });
    const edit = await app.get(`${page}/edit`);
    expectBoxes(edit.html, { quantity: "5" });
    expect(edit.html).toContain("2 on hand. 3 checked out.");
    const option = [String(second.id), second.path];
    expect(selectChoices(edit, "locationId")).toContainEqual(option);

    expect((await directCheckout(app, last, sku, 2)).status).toBe(302);
    expect((await inspect(id)).body).toMatchObject({
      item,
      on_hand_quantity: 0,
    });
    expect((await inBin()).body).toMatchObject({
      capacity: { item_count: 0, total_quantity: 0, weight_g: { used: 0 } },
      expected_items: [],
    });
    const empty = await app.get(`${page}/edit`);
    expect(selectChoices(empty, "locationId")).not.toContainEqual(option);
    expect(empty.html).toContain("0 on hand. 5 checked out.");
    expect((await app.get(LIST + filter)).html).not.toContain(
      `<td>${sku}</td>`,
    );
    expect((await api.get(PATH + filter)).body).toMatchObject({
      "stock-items": [],
    });
    expect((await api.get(PATH)).body).toMatchObject({
      "stock-items": [item],
      summary: { total_quantity: 5 },
    });
    expect((await app.get(LIST)).html).toContain("<td>5</td>");
    expect((await returnUnit(app, first, sku, bin.id)).status).toBe(302);
    expect((await inBin()).body).toMatchObject({
      expected_items: [{ quantity: 3, sku }],
    });
  });

  it("counts a hold once in a kit and keeps a reservation on the shelf until checkout", async () => {
    const room = await cables();
    const { api, app, batch, bin, book, inspect } = room;
    const kit = await addItem(api, itemBody(room));
    await attach(api, kit, batch, 4);
    await placeHold(api, batch, "Lee", undefined, 1);
    const order = await book("Max");
    const { path, fields } = await reserveForm(app, order, batch.sku);
    expect((await app.postRaw(path, { ...fields, quantity: "3" })).status).toBe(
      302,
    );
    const accessories = `${PATH}/${kit.id}/accessories`;
    const complete = { kit_summary: { readiness: { kind: "complete" } } };
    expect((await api.get(accessories)).body).toMatchObject(complete);
    expect((await checkOut(app, order, batch.sku)).status).toBe(302);
    for (const reply of [await api.get(accessories), await inspect(kit.id)]) {
      expect(reply.body).toMatchObject({
        kit_summary: {
          readiness: {
            blocking: [
              { available_quantity: 1, required_quantity: 4, sku: batch.sku },
            ],
            kind: "incomplete",
          },
        },
      });
    }
    expect((await inspect(batch.id)).body).toMatchObject({
      on_hand_quantity: 2,
    });
    const filter = "?tracking_mode=unit&kit_state=incomplete";
    expect((await api.get(PATH + filter)).body).toMatchObject({
      "stock-items": [{ sku: kit.sku }],
    });
    expect((await app.get(LIST + filter)).html).toContain(
      `<td>${kit.sku}</td>`,
    );
    expect((await app.get(`${LIST}/${kit.id}`)).html).toContain(
      "1 available, 4 needed",
    );
    expect((await returnUnit(app, order, batch.sku, bin.id)).status).toBe(302);
    expect((await api.get(accessories)).body).toMatchObject(complete);
  });
});
