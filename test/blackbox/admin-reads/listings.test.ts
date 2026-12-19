import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminReadShop } from "./shop.ts";

describeWithEnv("listing tab reads", { db: true, triggers: true }, () => {
  it("shows the listing and its group on the overview, edit form and roster", async () => {
    const { app, check, day } = await adminReadShop();
    const root = `/admin/listing/${day.id}`;
    await check(root, 9, "Day ticket", "Exhibition");
    await check(`${root}/edit`, 7, "Day ticket", "Exhibition", "Night ticket");
    await check(`${root}/attendees`, 11, "Day ticket", "Amy Visitor");
    await check(`${root}/questions`, 5, "Day ticket");
    await check(`${root}/attributes`, 5, "Day ticket");
    await check("/admin/calendar", 5, "Calendar", "Select a date");
    expect((await app.get("/admin/listing/999999/duplicate")).status).toBe(404);
  });

  it("skips attendee lookups on an empty roster", async () => {
    const { check, night } = await adminReadShop();
    const root = `/admin/listing/${night.id}`;
    await check(root, 7, "Night ticket");
    const html = await check(`${root}/attendees`, 4, "Night ticket");
    expect(html).not.toContain("Amy Visitor");
  });
});
