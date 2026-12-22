import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { addBooking, addGroup } from "#test/blackbox/seed.ts";
import { seedHoliday } from "#test/blackbox/shop-subjects.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminReadShop } from "./shop.ts";

describeWithEnv("admin catalogue reads", { db: true, triggers: true }, () => {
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
