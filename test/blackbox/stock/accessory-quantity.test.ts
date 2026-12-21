import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import { tableRows } from "#test/blackbox/record-pages.ts";
import { placeHold } from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  addItem,
  itemBody,
  LIST,
  moveItem,
  PATH,
  type StockRoom,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { rawDbClient } from "#test-utils/raw-db.ts";

/** Observe the IDs that cross the database boundary, not the SQL text. */
const readWithHolds = async <T>(request: () => Promise<T>) => {
  using batches = spy(rawDbClient(), "batch");
  const answer = await request();
  const results = await Promise.all(batches.calls.map((call) => call.returned));
  const held = results
    .flat()
    .flatMap((result) =>
      result?.columns.length === 2 && result.columns.includes("stockItemId")
        ? result.rows.map((row) => row.stockItemId)
        : [],
    );
  return { answer, held };
};

const kitDetails = (id: number) => [
  `${PATH}/${id}/accessories`,
  `/api/admin/warehouse/inspect?kind=stock_item&id=${id}`,
];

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
  it("reads holds for a filtered kit and its nested parts but not for unrelated stock", async () => {
    const room = await stockRoom();
    const { api, app } = room;
    const kit = await addItem(api, itemBody(room));
    const bag = await addBulkItem(room, { name: "Bag", sku: "BAG" });
    const cable = await addBulkItem(room);
    const spare = await addBulkItem(room, { name: "Spare", sku: "SPARE" });
    await attachPart(room, kit.id, bag.id, 1);
    await attachPart(room, bag.id, cable.id, 1);
    await placeHold(api, cable);
    await placeHold(api, spare);

    const filter = "?tracking_mode=unit&status=available&kit_state=incomplete";
    const selected = await readWithHolds(() => api.get(PATH + filter));
    expect(selected.held).toEqual([cable.id]);
    expect(selected.answer.body).toMatchObject({
      "stock-items": [kit],
      summary: { item_count: 1, total_quantity: 1 },
    });
    const sheet = await app.get(`/admin/stock/labels${filter}`);
    expect(sheet.html).toContain(kit.sku);
    for (const path of kitDetails(kit.id)) {
      const detail = await readWithHolds(() => api.get(path));
      expect(detail.held).toEqual([cable.id]);
      expect(detail.answer.body).toMatchObject({
        kit_summary: {
          readiness: {
            blocking: [{ available_quantity: 0, reason: "status" }],
            kind: "incomplete",
            reserved_count: 1,
          },
        },
      });
    }

    await placeHold(api, kit);
    const units = `${PATH}?tracking_mode=unit&status=`;
    const available = await readWithHolds(() => api.get(`${units}available`));
    expect(available.held).toEqual([kit.id]);
    expect(available.answer.body).toMatchObject({ "stock-items": [] });
    await moveItem(api, kit.id, "report_damaged", kit.revision);
    const reserved = await readWithHolds(() => api.get(`${units}reserved`));
    expect(reserved.held).toEqual([kit.id]);
    expect(reserved.answer.body).toMatchObject({
      "stock-items": [{ id: kit.id, status: "damaged" }],
    });
  });

  it("shares the free cables between required paths even when the list excludes the parts", async () => {
    const room = await stockRoom();
    const kit = await addItem(room.api, itemBody(room));
    const bag = await addBulkItem(room, {
      name: "Bag",
      quantity: 2,
      sku: "BAG",
    });
    const cable = await addBulkItem(room, { quantity: 9, weight_g: 100 });
    await attachPart(room, kit.id, cable.id, 1);
    await attachPart(room, kit.id, bag.id, 2);
    await attachPart(room, bag.id, cable.id, 3);

    const query = "?tracking_mode=unit&kit_state=";
    const selected = async (state: string) =>
      (await room.api.get(PATH + query + state)).body;
    const result = { "stock-items": [kit] };
    await placeHold(room.api, cable, "Ada", undefined, 2);
    expect(await selected("complete")).toMatchObject(result);
    await placeHold(room.api, cable, "Lee", undefined, 1);
    expect(await selected("incomplete")).toMatchObject(result);
    for (const path of kitDetails(kit.id)) {
      expect((await room.api.get(path)).body).toMatchObject({
        kit_summary: {
          readiness: {
            blocking: [
              {
                available_quantity: 6,
                item_id: cable.id,
                reason: "short_quantity",
                required_quantity: 7,
                status: "reserved",
              },
            ],
            kind: "incomplete",
            ready: 1,
            reserved_count: 1,
            total: 2,
          },
          weight_g: { total: 700 },
        },
      });
    }
    const page = await room.app.get(`${LIST}/${kit.id}`);
    expectIncludesAll(page.html, [
      "6 available, 7 needed",
      "(1/2 required ready) · 1 reserved",
    ]);

    const changed = await room.api.put(
      `${PATH}/${kit.id}/accessories/${bag.id}`,
      { required_in_kit: false },
    );
    expect(changed.status).toBe(200);
    expect(await selected("complete")).toMatchObject(result);
    const list = await room.app.get(`${LIST}${query}complete`);
    expectIncludesAll(list.html, ["<td>TENT-01</td>", "<td>Ready</td>"]);
  });

  it("counts held cables as ready by site choice but not during maintenance", async () => {
    const room = await stockRoom();
    const { api } = room;
    const kit = await addItem(api, itemBody(room));
    const cables = await addBulkItem(room, { quantity: 5 });
    await attachPart(room, kit.id, cables.id, 4);
    await placeHold(api, cables, "Ada", undefined, 2);
    const setting = await api.put("/api/admin/warehouse/settings", {
      reserved_ready_for_kit: true,
    });
    expect(setting.status).toBe(200);
    const summary = async () =>
      (await api.get(`${PATH}/${kit.id}/accessories`)).body;
    expect(await summary()).toMatchObject({
      kit_summary: {
        readiness: { blocking: [], kind: "complete", reserved_count: 1 },
      },
    });
    await moveItem(api, cables.id, "start_maintenance", cables.revision);
    expect(await summary()).toMatchObject({
      kit_summary: {
        readiness: {
          blocking: [{ available_quantity: 0, status: "maintenance" }],
          kind: "incomplete",
          reserved_count: 1,
        },
      },
    });
  });

  it("accepts 1,000 per link and keeps the saved count after a larger edit", async () => {
    const room = await stockRoom();
    const parent = await addItem(room.api, itemBody(room));
    const cables = await addBulkItem(room);
    const path = `${PATH}/${parent.id}/accessories`;
    const limit = 1_000;
    const attach = (quantity: number) =>
      room.api.post(path, {
        accessory_item_id: cables.id,
        quantity_required: quantity,
      });
    expect((await attach(limit + 1)).status).toBe(422);
    expect((await attach(limit)).status).toBe(201);
    const update = await room.api.put(`${path}/${cables.id}`, {
      quantity_required: limit + 1,
    });
    expect(update.status).toBe(422);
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
    expect(tableRows(page)[0]?.[4]).toBe(String(limit));
    expect(page.html).toContain(
      "(0/0 required ready) · 1 optional, not counted",
    );
  });
});
