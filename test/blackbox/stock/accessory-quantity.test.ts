import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { MAX_STOCK_LINK_QUANTITY } from "#shared/stock/primitives.ts";
import {
  addItem,
  itemBody,
  LIST,
  PATH,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("stock accessory quantities", { db: true }, () => {
  it("rejects unsafe quantities before they can make a stock page unreadable", async () => {
    const room = await stockRoom();
    const parent = await addItem(room.api, itemBody(room));
    const bulk = await addItem(
      room.api,
      itemBody(room, { name: "Cable", sku: "CABLE", tracking_mode: "bulk" }),
    );
    const path = `${PATH}/${parent.id}/accessories`;
    const limit = MAX_STOCK_LINK_QUANTITY;
    const attach = (quantity: number) =>
      room.api.post(path, {
        accessory_item_id: bulk.id,
        quantity_required: quantity,
      });
    expect((await attach(limit + 1)).status).toBe(400);
    expect((await attach(limit)).status).toBe(201);
    const update = await room.api.put(`${path}/${bulk.id}`, {
      quantity_required: limit + 1,
    });
    expect(update.status).toBe(400);
    expect((await room.api.get(path)).body).toEqual({
      accessories: [
        {
          accessory_item_id: bulk.id,
          packed_inside_parent: false,
          parent_item_id: parent.id,
          quantity_required: limit,
          required_in_kit: false,
        },
      ],
      kit_summary: {
        footprint_cm2: {
          measured_items: 0,
          packed_inside: 0,
          total: 0,
          unmeasured_items: 2,
        },
        readiness: {
          blocking: [],
          kind: "complete",
          optional_count: 1,
          ready: 0,
          reserved_count: 0,
          total: 0,
        },
        volume_cm3: {
          measured_items: 0,
          packed_inside: 0,
          total: 0,
          unmeasured_items: 2,
        },
        weight_g: { measured_items: 0, total: 0, unmeasured_items: 2 },
      },
      parents: [],
    });
    const page = await room.app.get(`${LIST}/${parent.id}`);
    expect(page.status).toBe(200);
    expect(page.html).toContain(`<td>${limit}</td>`);
    expect(page.html).toContain(
      "(0/0 required ready) · 1 optional, not counted",
    );
  });
});
