import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import type { App } from "#test/blackbox/driver.ts";
import { addGroup, addListing, openShop } from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  measureWarmRequest,
  recordQueries,
} from "#test-utils/record-queries.ts";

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

  it("batches audit log writes with CSV export reads", async () => {
    const { api, app } = await openShop();
    await addListing(api, { max_attendees: 10, name: "CSV Ticket" });
    const listings = await measuredGet(app, "/admin/listings/csv");
    expect(listings.calls).toBeLessThanOrEqual(3);
    expect(listings.result.html).toContain("CSV Ticket");

    const calendar = await measuredGet(
      app,
      "/admin/calendar/export?date=2026-06-01",
    );
    expect(calendar.calls).toBeLessThanOrEqual(3);

    const attendees = await measuredGet(app, "/admin/attendees/csv");
    expect(attendees.calls).toBeLessThanOrEqual(3);
  });

  it("skips disabled category and attribute link reads on admin APIs", async () => {
    const { api, app } = await openShop();
    const group = await addGroup(api, "No Cat Group");
    const listing = await addListing(api, {
      group_ids: [group],
      max_attendees: 10,
      name: "No Cat Ticket",
    });
    expect(
      (await app.submit("/admin/features/categories", { enabled: null }))
        .status,
    ).toBe(302);
    expect(
      (await app.submit("/admin/features/attributes", { enabled: null }))
        .status,
    ).toBe(302);
    const reads: string[] = [];
    using _trace = { [Symbol.dispose]: recordQueries(reads) };
    expect((await api.get(`/api/admin/listings/${listing.id}`)).status).toBe(
      200,
    );
    expect((await api.get(`/api/admin/groups/${group}`)).status).toBe(200);
    expect((await app.get(`/admin/listing/${listing.id}/edit`)).status).toBe(
      200,
    );
    expect((await app.get(`/admin/groups/${group}/edit`)).status).toBe(200);
    expect(reads.join(" ")).not.toMatch(
      /\b(?:category_listings|category_groups|attribute_option_links)\b/i,
    );
  });
});
