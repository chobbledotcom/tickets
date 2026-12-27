import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { addBooking, addGroup } from "#test/blackbox/seed.ts";
import { formToken, toggleFeature } from "#test/blackbox/settings.ts";
import { seedHoliday } from "#test/blackbox/shop-subjects.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { recordQueries } from "#test-utils/record-queries.ts";
import { adminReadShop } from "./shop.ts";

describeWithEnv("admin catalogue reads", { db: true, triggers: true }, () => {
  it("skips the queries for disabled catalogue features", async () => {
    const { app, group } = await adminReadShop();
    const token = await formToken(app);
    const queries = async (path: string) => {
      const reads: string[] = [];
      using _trace = { [Symbol.dispose]: recordQueries(reads) };
      const page = await app.get(path);
      expect(page.status, path).toBe(200);
      expect(page.html).toContain("Day ticket");
      return reads.join(" ");
    };
    const listings = ["/admin/listings", `/admin/listings/csv?group=${group}`];
    const attributes = "attribute_option_links";
    const servicing = "MAX(hold.end_at)";
    const enabled = await queries("/admin");
    expect(enabled).toContain(servicing);
    expect(enabled).toContain(attributes);
    for (const path of listings) {
      expect(await queries(path)).toContain(attributes);
    }

    await toggleFeature(app, token, "attributes", false);
    const dashboard = await queries("/admin");
    expect(dashboard).not.toContain(attributes);
    expect(dashboard).toContain(servicing);
    for (const path of listings) {
      expect(await queries(path)).not.toContain(attributes);
    }
    await toggleFeature(app, token, "servicing", false);
    expect(await queries("/admin")).not.toContain(servicing);
  });

  it("shows new bookings on the dashboard without a call per attendee", async () => {
    const { api, check, night } = await adminReadShop();
    await check("/admin", 2, "Day ticket", "Night ticket", "Amy Visitor");
    const eve = await addBooking(api, night, {
      email: "eve@example.com",
      name: "Eve Visitor",
    });
    await seedHoliday(api, "Winter break");
    const html = await check(
      "/admin",
      2,
      "Eve Visitor",
      "Amy Visitor",
      "Winter break",
    );
    expect(html.indexOf("Eve Visitor")).toBeLessThan(
      html.indexOf("Amy Visitor"),
    );
    const log = await check(
      "/admin/log",
      2,
      `<a href="/admin/attendees/${eve}">Eve Visitor</a>`,
      `<a href="/admin/listing/${night.id}">Night ticket</a>`,
      "Amy Visitor",
      "Day ticket",
    );
    expect(log.indexOf("Eve Visitor")).toBeLessThan(log.indexOf("Amy Visitor"));
  });

  it("reads the group's listings with the filters on the page and in the CSV", async () => {
    const { api, check, group } = await adminReadShop();
    const all = ["Day ticket", "Night ticket", "Exhibition"];
    await check("/admin/listings", 2, ...all);
    await check("/admin/listings?group=9999", 2, ...all);
    await check(`/admin/listings?group=${group}x`, 2, ...all);
    const members = await check(
      `/admin/listings?group=${group}`,
      2,
      "Day ticket",
      "Exhibition",
    );
    expect(members).not.toContain("Night ticket");
    const csv = await check(
      `/admin/listings/csv?group=${group}`,
      3,
      "Day ticket",
    );
    expect(csv).not.toContain("Night ticket");
    const empty = await addGroup(api, "Empty group");
    const header = await check(
      `/admin/listings/csv?group=${empty}`,
      3,
      "Name,Status,Type",
    );
    expect(header.trim().split("\n")).toHaveLength(1);
  });
});
