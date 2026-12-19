import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { hire, today } from "#test/blackbox/stock/allocations/helpers.ts";
import { changeItem, LIST, PATH } from "#test/blackbox/stock/items.ts";
import { addLocation } from "#test/blackbox/stock/locations.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("warehouse > on hand", { db: true }, () => {
  it("keeps kit shortages, location totals and physical moves in step with returns", async () => {
    const room = await hire("Sound");
    const { api, app, bin } = room;
    const other = await addLocation(api, ["bin", "B2"]);
    const speaker = await room.unit("SPK");
    const cables = await room.bulk("CBL", 5);
    await room.requireAccessory(speaker, cables, 4);
    const first = await room.checkOut(await room.book("A", today()), cables, 3);
    const onHand = (id: number) =>
      app.get(`${LIST}?location_id=${id}&quantity=on_hand`);
    const inspect = `/api/admin/warehouse/inspect?kind=stock_item&id=${speaker.id}`;
    const kit = `${PATH}/${speaker.id}/accessories`;
    const blocked = async (available: number) => {
      for (const url of [kit, inspect]) {
        expect((await api.get(url)).body).toMatchObject({
          kit_summary: {
            readiness: {
              blocking: [
                {
                  available_quantity: available,
                  required_quantity: 4,
                  sku: "CBL",
                },
              ],
              kind: "incomplete",
            },
          },
        });
      }
      expect((await app.get(`${LIST}/${speaker.id}`)).html).toContain(
        `${available} available, 4 needed`,
      );
      expect((await app.get(`${LIST}?kit_state=incomplete`)).html).toContain(
        "<td>SPK</td>",
      );
    };
    await blocked(2);
    expectIncludesAll((await onHand(bin.id)).html, [
      "<td>CBL</td>",
      "<td>2</td>",
    ]);
    expect(
      (await api.get(`${PATH}?location_id=${bin.id}&quantity=on_hand`)).body,
    ).toMatchObject({
      "stock-items": expect.arrayContaining([
        expect.objectContaining({ quantity: 2, sku: "CBL" }),
      ]),
    });
    expect((await app.get(`${LIST}/${cables.id}/edit`)).html).toContain(
      "2 on hand. 3 checked out.",
    );
    const second = await room.checkOut(
      await room.book("B", today()),
      cables,
      2,
    );
    await blocked(0);
    expect((await app.get(`${LIST}/${cables.id}/edit`)).html).toContain(
      "You cannot move a stock item with this status. Change its status first, then move it.",
    );
    expect((await onHand(bin.id)).html).not.toContain("<td>CBL</td>");
    expect((await app.get(LIST)).html).toContain("<td>CBL</td>");
    const move = { location_id: other.id, revision: cables.revision };
    expect((await changeItem(api, cables.id, move)).status).toBe(409);
    expect((await api.post(`${PATH}/${cables.id}/move`, move)).status).toBe(
      409,
    );
    const moved = await api.post(`${PATH}/${speaker.id}/move`, {
      ...move,
      include_accessories: true,
      revision: speaker.revision,
    });
    expect(moved.body).toMatchObject({
      moved_accessories: [],
      skipped_accessories: [{ reason: "not_movable", sku: "CBL" }],
    });
    expect((await room.current(cables)).location_id).toBe(bin.id);
    await room.move(second, "return");
    const partial = await api.post(`${PATH}/${cables.id}/move`, move);
    expect(partial.status).toBe(200);
    expect(partial.body).toMatchObject({
      partial_moves: [{ count: 2, out: 3, sku: "CBL" }],
    });
    expect((await onHand(other.id)).html).toContain("<td>2</td>");
    await room.move(first, "return");
    expect((await onHand(other.id)).html).toContain("<td>5</td>");
    expect((await api.get(kit)).body).toMatchObject({
      kit_summary: { readiness: { blocking: [], kind: "complete" } },
    });
  });
});
