import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import type { App } from "#test/blackbox/driver.ts";
import { addGroup, addListing, openShop } from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { measureWarmRequest } from "#test-utils/record-queries.ts";

const measuredGet = (app: App, path: string) => {
  const visit = async () => {
    const page = await app.get(path);
    expect(page.status).toBe(200);
    return page;
  };
  return measureWarmRequest(visit, visit);
};

describeWithEnv("admin export reads", { db: true }, () => {
  it("exports a listing with its facets in three calls", async () => {
    const { api, app } = await openShop();
    const group = await addGroup(api, "Export Group");
    const child = await addListing(api, {
      group_ids: [group],
      max_attendees: 10,
      name: "Export Child",
    });
    await addListing(api, {
      child_listing_ids: [child.id],
      max_attendees: 10,
      name: "Export Parent",
    });
    const { calls, result } = await measuredGet(
      app,
      `/admin/listing/${child.id}/export.json`,
    );
    expect(calls).toBe(3);
    expect(JSON.parse(result.html).parents).toEqual(["Export Parent"]);
  });

  it("exports a group with its members in three calls", async () => {
    const { api, app } = await openShop();
    const group = await addGroup(api, "Export Package");
    await addListing(api, {
      group_ids: [group],
      max_attendees: 10,
      name: "Package Member",
    });
    const { calls, result } = await measuredGet(
      app,
      `/admin/groups/${group}/export.json`,
    );
    expect(calls).toBe(3);
    expect(JSON.parse(result.html).members[0].listing).toBe("Package Member");
  });
});
