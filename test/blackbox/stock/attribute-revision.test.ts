import { assertExists } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { addAttribute } from "#test/blackbox/attributes/support.ts";
import {
  addItem,
  itemBody,
  savedItem,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import * as stockLocations from "#test/blackbox/stock/locations.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("stock attribute revisions", { db: true }, () => {
  it("keeps the form selection when a client saves an old revision", async () => {
    const { api, app, bin } = await stockRoom();
    await app.submit("/admin/features/attributes", { enabled: "true" });
    const mains = await addAttribute(api, "Power", "Mains", "stock");
    const battery = await addAttribute(api, "Supply", "Battery", "stock");
    const item = await addItem(
      api,
      itemBody({ bin }, { attribute_option_ids: [mains.optionId] }),
    );
    const path = `/api/admin/stock-items/${item.id}`;
    const saved = await app.submit(`/admin/stock/items/${item.id}/attributes`, {
      optionIds: [String(battery.optionId)],
      revision: String(item.revision),
    });
    expect(saved.status).toBe(302);
    const stale = await api.put(path, {
      attribute_option_ids: [mains.optionId],
      revision: item.revision,
    });
    expect(stale.status).toBe(409);
    const current = savedItem(await api.get(path));
    expect([current.revision, current.attribute_option_ids]).toEqual([
      item.revision + 1,
      [battery.optionId],
    ]);
  });

  it("refuses an old location form and a choice from the wrong scope", async () => {
    const { api, app, bin } = await stockRoom();
    await app.submit("/admin/features/attributes", { enabled: "true" });
    const cold = await addAttribute(api, "Temperature", "Cold", "location");
    const wrong = await addAttribute(api, "Power", "Mains", "stock");
    const apiPath = `${stockLocations.PATH}/${bin.id}`;
    const tab = `${stockLocations.LIST}/${bin.id}/attributes`;
    const old = await app.get(tab);
    const change = await api.put(apiPath, {
      attribute_option_ids: [cold.optionId],
      revision: bin.revision,
    });
    expect(change.status).toBe(200);
    const stale = await app.submitPage(old, tab, { optionIds: null });
    assertExists(stale.location);
    expect((await app.get(stale.location)).html).toContain(
      "This location changed after you opened it.",
    );
    const invalid = await app.submit(tab, {
      optionIds: [String(wrong.optionId)],
    });
    assertExists(invalid.location);
    expect((await app.get(invalid.location)).html).toContain(
      "A choice is not available.",
    );
    expect(
      await api.statusOf("PUT", apiPath, {
        attribute_option_ids: [wrong.optionId],
        revision: bin.revision + 1,
      }),
    ).toBe(400);
    expect(
      await api.statusOf("PUT", apiPath, {
        name: "Renamed",
        revision: bin.revision + 1,
      }),
    ).toBe(200);
    expect(
      (await stockLocations.listed(api)).find(({ id }) => id === bin.id),
    ).toMatchObject({
      attribute_option_ids: [cold.optionId],
      name: "Renamed",
      revision: bin.revision + 2,
    });
    expect(
      await api.statusOf("PUT", apiPath, {
        attribute_option_ids: [],
        revision: bin.revision + 2,
      }),
    ).toBe(200);
    expect(
      (await stockLocations.listed(api)).find(({ id }) => id === bin.id),
    ).toMatchObject({
      attribute_option_ids: [],
      revision: bin.revision + 3,
    });
  });
});
