import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { HOLD_API, placeHold } from "#test/blackbox/stock/holds.ts";
import { addBulkItem, PATH, stockRoom } from "#test/blackbox/stock/items.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("Admin API hold requests", { db: true }, () => {
  it("accepts part of a batch but only releases an entire hold", async () => {
    const room = await stockRoom();
    const { api } = room;
    const item = await addBulkItem(room, { extra: true });
    const hold = await placeHold(api, item, "Ada", undefined, 2);
    expect(hold.quantity).toBe(2);
    const release = await api.post(`${HOLD_API}/${hold.id}/release`, {
      quantity: 1,
      revision: hold.revision,
      stock_item_id: item.id,
    });
    expect(release.status).toBe(400);
    const live = await api.get(`${PATH}/${item.id}/holds`);
    expect(live.body).toEqual({ holds: [hold] });
  });
});
