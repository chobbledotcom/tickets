import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { addBooking } from "#test/blackbox/seed.ts";
import { directCheckout, returnUnit } from "#test/blackbox/stock/handover.ts";
import {
  addBulkItem,
  addItem,
  attach,
  changeItem,
  errorOf,
  itemBody,
  itemRefusal,
  link,
  moveItem,
  PATH,
  savedItem,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { addLocation } from "#test/blackbox/stock/locations.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const cablesOut = async () => {
  const room = await stockRoom();
  const { api, app, listing } = room;
  const speaker = await addItem(api, itemBody(room, { sku: "SPK" }));
  const cables = await addBulkItem(room, { quantity: 5, weight_g: 100 });
  await attach(api, speaker, cables, 4);
  await link(api, listing.id, cables, 5);
  const other = await addLocation(api, ["bin", "B2"], { max_weight_g: 200 });
  const borrow = async (name: string, count: number) => {
    const id = await addBooking(api, listing, { name });
    expect((await directCheckout(app, id, cables.sku, count)).status).toBe(302);
    return id;
  };
  const first = await borrow("Sam", 3);
  const current = async () => savedItem(await api.get(`${PATH}/${cables.id}`));
  return { ...room, borrow, cables, current, first, other, speaker };
};

describeWithEnv("moves of stock on hand", { db: true }, () => {
  it("protects the loan from a whole-batch command or an edit that leaves nothing to move", async () => {
    const { api, app, cables, current, first, other } = await cablesOut();
    const batch = await current();
    const { id, revision } = batch;
    for (const event of [
      "check_out",
      "dispatch_transfer",
      "retire",
      "report_missing",
      "report_damaged",
      "start_maintenance",
    ] as const) {
      expect(errorOf(await moveItem(api, id, event, revision))).toEqual(
        itemRefusal("has_reservation"),
      );
    }
    for (const edit of [
      { quantity: 2 },
      { quantity: 1, tracking_mode: "unit" },
    ]) {
      expect(errorOf(await changeItem(api, id, { ...edit, revision }))).toEqual(
        itemRefusal("has_reservation"),
      );
    }
    const move = { location_id: other.id, revision };
    const empty = await changeItem(api, id, { ...move, quantity: 3 });
    expect(errorOf(empty)).toEqual(itemRefusal("not_movable"));
    expect(await current()).toEqual(batch);
    expect(savedItem(await changeItem(api, id, move))).toMatchObject({
      location_id: other.id,
      quantity: cables.quantity,
      status: "available",
    });
    const sent = await returnUnit(app, first, cables.sku, other.id);
    expect(sent.status).toBe(302);
    const returned = await api.get(
      `${PATH}?location_id=${other.id}&quantity=on_hand`,
    );
    expect(returned.body).toMatchObject({
      "stock-items": [{ quantity: 5, sku: cables.sku }],
    });
  });

  it("skips an empty shelf and moves only the returned cables, alone or with the kit", async () => {
    const { api, app, bin, borrow, cables, current, first, other, speaker } =
      await cablesOut();
    const second = await borrow("Jo", 2);
    const batch = await current();
    const move = { location_id: other.id, revision: batch.revision };
    const path = `${PATH}/${cables.id}/move`;
    for (const reply of [
      await changeItem(api, cables.id, move),
      await changeItem(api, cables.id, { ...move, quantity: 6 }),
      await api.post(path, move),
    ]) {
      expect(errorOf(reply)).toEqual(itemRefusal("not_movable"));
    }
    const kitPath = `${PATH}/${speaker.id}/move`;
    const alone = await api.post(kitPath, {
      ...move,
      include_accessories: true,
      revision: speaker.revision,
    });
    expect(alone.body).toMatchObject({
      moved_accessories: [],
      skipped_accessories: [{ reason: "not_movable", sku: cables.sku }],
    });
    expect(await current()).toEqual(batch);
    expect((await returnUnit(app, second, cables.sku, bin.id)).status).toBe(
      302,
    );
    const partial = await api.post(path, {
      ...move,
      revision: (await current()).revision,
    });
    const counts = {
      location_capacity: { total_quantity: 3, weight_g: { used: 200 } },
      partial_moves: [{ count: 2, out: 3, sku: cables.sku }],
    };
    expect(partial.body).toMatchObject({
      ...counts,
      item: { location_id: other.id, quantity: 5 },
    });
    const together = await api.post(kitPath, {
      include_accessories: true,
      location_id: bin.id,
      revision: savedItem(alone).revision,
    });
    expect(together.body).toMatchObject({
      ...counts,
      moved_accessories: [{ sku: cables.sku }],
      skipped_accessories: [],
    });
    expect((await current()).location_id).toBe(bin.id);
    expect((await returnUnit(app, first, cables.sku, bin.id)).status).toBe(302);
    const restored = await api.get(
      `${PATH}?location_id=${bin.id}&quantity=on_hand`,
    );
    expect(restored.body).toMatchObject({
      summary: { total_quantity: 6, weight_g: { total: 500 } },
    });
  });
});
