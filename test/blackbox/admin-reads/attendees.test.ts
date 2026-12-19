import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { addBooking } from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminReadShop } from "./shop.ts";

describeWithEnv("attendee browser reads", { db: true, triggers: true }, () => {
  it("keeps all page rows in one batch per stage and limits the group result", async () => {
    const { api, check, group, night } = await adminReadShop();
    await check("/admin/attendees", 5, "Amy Visitor", "Day ticket");
    await addBooking(api, night, {
      email: "buyer2@example.com",
      name: "Evening Buyer",
    });
    await check(
      "/admin/attendees",
      5,
      "Amy Visitor",
      "Evening Buyer",
      "Night ticket",
    );
    const groupPage = await check(
      `/admin/attendees?group=${group}`,
      6,
      "Amy Visitor",
    );
    expect(groupPage).not.toContain("Evening Buyer");
  });
});
