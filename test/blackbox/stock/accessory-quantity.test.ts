import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  addItem,
  itemBody,
  LIST,
  PATH,
  type StockRoom,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const bulk = (room: StockRoom, sku: string, quantity = 1) =>
  addItem(
    room.api,
    itemBody(room, { name: sku, quantity, sku, tracking_mode: "bulk" }),
  );

const attachPart = async (
  room: StockRoom,
  parentId: number,
  accessoryId: number,
  quantity: number,
  required = true,
) => {
  const result = await room.api.post(`${PATH}/${parentId}/accessories`, {
    accessory_item_id: accessoryId,
    quantity_required: quantity,
    required_in_kit: required,
  });
  expect(result.status).toBe(201);
};

describeWithEnv("stock accessory quantities", { db: true }, () => {
  it("counts cables through both required paths even when the list excludes the parts", async () => {
    const room = await stockRoom();
    const kit = await addItem(room.api, itemBody(room));
    const bag = await bulk(room, "BAG", 2);
    const cable = await bulk(room, "CABLE", 6);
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

  it("keeps a kit with an unsafe total visible for repair on every read", async () => {
    const room = await stockRoom();
    const kit = await bulk(room, "KIT");
    const bag = await bulk(room, "BAG");
    const cable = await bulk(room, "CABLE");
    const path = `${PATH}/${kit.id}/accessories`;
    await attachPart(room, kit.id, bag.id, 100_000_000);
    await attachPart(room, bag.id, cable.id, 100_000_000);

    const filter = "?kit_state=quantity_overflow";
    const list = await room.app.get(LIST + filter);
    expect(list.status).toBe(200);
    expectIncludesAll(list.html, ["<td>KIT</td>", "Check the quantities"]);
    expect(list.html).not.toContain("<td>BAG</td>");
    expect((await room.api.get(PATH + filter)).body).toMatchObject({
      "stock-items": [{ id: kit.id }],
    });
    const page = await room.app.get(`${LIST}/${kit.id}`);
    expectIncludesAll(page.html, [
      "This kit is too large to count.",
      "<td>100000000</td>",
    ]);
    const inspect = `/api/admin/warehouse/inspect?kind=stock_item&id=${kit.id}`;
    for (const url of [path, inspect]) {
      expect((await room.api.get(url)).body).toMatchObject({
        kit_summary: { readiness: { blocking: [], kind: "quantity_overflow" } },
      });
    }

    const repair = await room.api.put(`${path}/${bag.id}`, {
      quantity_required: 1,
    });
    expect(repair.status).toBe(200);
    expect((await room.api.get(PATH + filter)).body).toMatchObject({
      "stock-items": [],
    });
    expect((await room.api.get(path)).body).toMatchObject({
      kit_summary: { readiness: { kind: "incomplete", total: 2 } },
    });
  });

  it("rejects unsafe quantities before they can make a stock page unreadable", async () => {
    const room = await stockRoom();
    const parent = await addItem(room.api, itemBody(room));
    const bulk = await addItem(
      room.api,
      itemBody(room, { name: "Cable", sku: "CABLE", tracking_mode: "bulk" }),
    );
    const path = `${PATH}/${parent.id}/accessories`;
    const limit = Number.MAX_SAFE_INTEGER;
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
