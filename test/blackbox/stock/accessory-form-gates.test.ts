import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { addBooking } from "#test/blackbox/seed.ts";
import { boxText, toggleFeature } from "#test/blackbox/settings.ts";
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
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("accessory forms", { db: true }, () => {
  it("refuses old forms and both confirmations when Warehouse is off", async () => {
    const room = await stockRoom();
    const { api, app, listing } = room;
    const kit = await addItem(api, itemBody(room));
    const cable = await addBulkItem(room);
    const plug = await addBulkItem(room, { name: "Plug", sku: "PLUG" });
    await attach(api, kit, cable, 2);
    await link(api, listing.id, kit, 1);
    await addBooking(api, listing, { name: "Alex" });

    const parent = `${LIST}/${kit.id}`;
    const page = await app.get(parent);
    const action = `${parent}/accessories`;
    const detach = `${action}/${cable.id}/detach`;
    const fields = {
      accessoryItemId: String(plug.id),
      quantityRequired: "3",
      requiredInKit: "true",
    };
    const added = await app.submitPage(page, action, fields);
    const removed = await app.submitPage(page, detach);
    for (const review of [added, removed]) {
      expect(review.status).toBe(409);
      expect(boxText(review.html, "confirmImpact")).toMatch(/^[a-f0-9]{64}$/);
    }

    const path = `${PATH}/${kit.id}/accessories`;
    const before = await api.get(path);
    expect(before.status).toBe(200);
    const csrfToken = boxText(page.html, "csrfToken");
    await toggleFeature(app, csrfToken, "warehouse", false);
    expect(await api.statusOf("GET", path)).toBe(403);
    expect((await app.submitPage(page, action, fields)).status).toBe(404);
    expect((await app.submitPage(page, detach)).status).toBe(404);
    expect((await app.submitPage(added, action)).status).toBe(404);
    expect((await app.submitPage(removed, detach)).status).toBe(404);
    await toggleFeature(app, csrfToken, "warehouse", true);
    expect((await api.get(path)).body).toEqual(before.body);
  });
});
