import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  addBulkItem,
  addItem,
  itemBody,
  LIST,
  PATH,
  type StockRoom,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const attachPart = async (
  room: StockRoom,
  parentId: number,
  accessoryId: number,
  quantity: number,
) => {
  const result = await room.api.post(`${PATH}/${parentId}/accessories`, {
    accessory_item_id: accessoryId,
    quantity_required: quantity,
    required_in_kit: true,
  });
  expect(result.status).toBe(201);
};

describeWithEnv("stock accessory quantities", { db: true }, () => {
  it("counts cables through both required paths even when the list excludes the parts", async () => {
    const room = await stockRoom();
    const kit = await addItem(room.api, itemBody(room));
    const bag = await addBulkItem(room, {
      name: "Bag",
      quantity: 2,
      sku: "BAG",
    });
    const cable = await addBulkItem(room, { quantity: 6 });
    await attachPart(room, kit.id, cable.id, 1);
    await attachPart(room, kit.id, bag.id, 2);
    await attachPart(room, bag.id, cable.id, 3);

    const query = "?tracking_mode=unit&kit_state=";
    const selected = (state: string) => room.api.get(PATH + query + state);
    expect((await selected("incomplete")).body).toMatchObject({
      "stock-items": [{ id: kit.id }],
    });
    const page = await room.app.get(`${LIST}/${kit.id}`);
    expect(page.html).toContain("6 on hand, 7 needed");

    const changed = await room.api.put(
      `${PATH}/${kit.id}/accessories/${bag.id}`,
      { required_in_kit: false },
    );
    expect(changed.status).toBe(200);
    expect((await selected("complete")).body).toMatchObject({
      "stock-items": [{ id: kit.id }],
    });
    const list = await room.app.get(`${LIST}${query}complete`);
    expectIncludesAll(list.html, ["<td>TENT-01</td>", "<td>Ready</td>"]);
  });

  it("accepts 10,000 per link and keeps the saved count after a larger edit", async () => {
    const room = await stockRoom();
    const parent = await addItem(room.api, itemBody(room));
    const cables = await addBulkItem(room);
    const path = `${PATH}/${parent.id}/accessories`;
    const limit = 10_000;
    const attach = (quantity: number) =>
      room.api.post(path, {
        accessory_item_id: cables.id,
        quantity_required: quantity,
      });
    expect((await attach(limit + 1)).status).toBe(400);
    expect((await attach(limit)).status).toBe(201);
    const update = await room.api.put(`${path}/${cables.id}`, {
      quantity_required: limit + 1,
    });
    expect(update.status).toBe(400);
    const weight = { measured_items: 0, total: 0, unmeasured_items: 2 };
    const space = { ...weight, packed_inside: 0 };
    expect((await room.api.get(path)).body).toEqual({
      accessories: [
        {
          accessory_item_id: cables.id,
          packed_inside_parent: false,
          parent_item_id: parent.id,
          quantity_required: limit,
          required_in_kit: false,
        },
      ],
      kit_summary: {
        footprint_cm2: space,
        readiness: {
          blocking: [],
          kind: "complete",
          optional_count: 1,
          ready: 0,
          reserved_count: 0,
          total: 0,
        },
        volume_cm3: space,
        weight_g: weight,
      },
      parents: [],
    });
    const page = await room.app.get(`${LIST}/${parent.id}`);
    expect(page.status).toBe(200);
    expectIncludesAll(page.html, [
      `<td>${limit}</td>`,
      "(0/0 required ready) · 1 optional, not counted",
    ]);
  });
});
