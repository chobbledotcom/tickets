import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { addBooking } from "#test/blackbox/seed.ts";
import { seedHoliday } from "#test/blackbox/shop-subjects.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminReadShop } from "./shop.ts";

describeWithEnv("admin catalogue reads", { db: true, triggers: true }, () => {
  it("shows new bookings on the dashboard without a call per attendee", async () => {
    const { api, check, night } = await adminReadShop();
    await check("/admin", 2, "Day ticket", "Night ticket", "Amy Visitor");
    await check("/admin/log", 3, "Day ticket", "Amy Visitor");
    await addBooking(api, night, {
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
  });

  it("only looks up members for a group on the listings page", async () => {
    const { check, group } = await adminReadShop();
    const all = ["Day ticket", "Night ticket", "Exhibition"];
    await check("/admin/listings", 2, ...all);
    await check("/admin/listings?group=9999", 2, ...all);
    const members = await check(
      `/admin/listings?group=${group}`,
      3,
      "Day ticket",
      "Exhibition",
    );
    expect(members).not.toContain("Night ticket");
  });
});
