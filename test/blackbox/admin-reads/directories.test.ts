import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { followTo } from "#test/blackbox/settings.ts";
import {
  seedExternalLink,
  seedExternalSource,
  seedLogisticsAgent,
  seedUser,
} from "#test/blackbox/shop-subjects.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminReadShop } from "./shop.ts";

describeWithEnv("admin directory reads", { db: true, triggers: true }, () => {
  it("keeps each link under its source with no extra call per source", async () => {
    const { api, check, day, night } = await adminReadShop();
    const path = "/admin/external-sources";
    await check(path, 2, "No sources yet.");
    const east = await seedExternalSource(api, "East shop");
    await seedExternalLink(api, east, day.id, "FIRST");
    await check(path, 2, "East shop", "FIRST");
    await seedExternalSource(api, "Empty shop");
    const west = await seedExternalSource(api, "West shop");
    await seedExternalLink(api, west, day.id, "WEST");
    await seedExternalLink(api, east, night.id, "SECOND");
    const html = await check(path, 2, "No links yet.", "West shop");
    expect(html).toMatch(
      /East shop[\s\S]*FIRST[\s\S]*SECOND[\s\S]*Empty shop[\s\S]*No links yet\.[\s\S]*West shop[\s\S]*WEST/,
    );
  });

  it("reads all driver assignments together and shows the current set per user", async () => {
    const { app, check } = await adminReadShop();
    const users = "/admin/users";
    const blue = await seedLogisticsAgent(app, "Blue van");
    const red = await seedLogisticsAgent(app, "Red van");
    const sam = await seedUser(app, "samdriver", "agent");
    const save = async (id: number, ...vans: number[]) => {
      const path = `${users}/${id}/agents`;
      const saved = await app.submit(path, { agentIds: vans.map(String) });
      await followTo(app, saved, users, "Agents updated");
    };
    await save(sam, blue, red);
    await check(users, 2, "samdriver", "Blue van, Red van");
    const pat = await seedUser(app, "patdriver", "agent");
    await save(pat, red);
    await save(sam, blue);
    const html = await check(users, 2, "samdriver", "patdriver");
    const drivers = html
      .split("</tr>")
      .filter((row) => row.includes("driver</a>"));
    expect(
      drivers.map((row) => row.match(/<small>(.*?)<\/small>/)?.[1]),
    ).toEqual(["Blue van", "Red van"]);
  });
});
