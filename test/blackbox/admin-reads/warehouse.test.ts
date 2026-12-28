import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { checkboxValues } from "#test/blackbox/record-pages.ts";
import { addImage } from "#test/blackbox/seed.ts";
import {
  addItem,
  itemBody,
  LIST,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { addLocation } from "#test/blackbox/stock/locations.ts";
import { addPool } from "#test/blackbox/stock/pools.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { checkAdminPage } from "./shop.ts";

describeWithEnv(
  "warehouse tab reads",
  { db: true, storage: "local", triggers: true },
  () => {
    it("keeps staff notes beside the correct stock details and image selections", async () => {
      const room = await stockRoom();
      const { api, app, bin } = room;
      const item = await addItem(api, itemBody(room, { weight_g: 9000 }));
      const path = `${LIST}/${item.id}`;
      const location = `/admin/stock/locations/${bin.id}`;
      const itemNote = "Dry the tent before storage";
      const locationNote = "Use the back door";
      await app.submit(`${path}/note`, { note: itemNote });
      await app.submit(`${location}/note`, { note: locationNote });
      const check = checkAdminPage(app);
      await check(path, 2, itemNote, "History", item.sku, bin.path);
      await check(location, 2, locationNote, "Capacity", "9 kg");
      const spare = await addLocation(api, ["bin", "SPARE"]);
      const pool = await addPool(api, "Festival equipment");
      await check(`${path}/edit`, 2, itemNote, spare.path, pool.name);
      expect((await app.get(`${LIST}/999999/edit`)).status).toBe(404);
      expect((await app.get("/admin/stock/locations/999999")).status).toBe(404);
      const refused = await app.submit(`${path}/edit`, {
        lengthMm: "1.5",
        name: "Summer tent",
      });
      expect(refused.status).toBe(400);
      expectIncludesAll(refused.html, [
        itemNote,
        spare.path,
        pool.name,
        'value="Summer tent"',
      ]);

      const tent = await addImage(api, "Flysheet", {
        item_id: item.id,
        item_type: "stock_item",
      });
      const store = await addImage(api, "Entrance", {
        item_id: bin.id,
        item_type: "stock_location",
      });
      for (const [root, note, otherNote, selected] of [
        [path, itemNote, locationNote, tent],
        [location, locationNote, itemNote, store],
      ] as const) {
        const html = await check(
          `${root}/images`,
          2,
          note,
          "Flysheet",
          "Entrance",
        );
        expect(html).not.toContain(otherNote);
        expect(checkboxValues(html, "imageIds").checked).toEqual([
          String(selected),
        ]);
      }
    });
  },
);
