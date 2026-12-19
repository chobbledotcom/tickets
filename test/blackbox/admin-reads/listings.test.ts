import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  datedBuyer,
  FAIR_DATES,
  openDailyFair,
} from "#test/blackbox/bookings/discos.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminReadShop, checkAdminPage } from "./shop.ts";

describeWithEnv("listing tab reads", { db: true, triggers: true }, () => {
  it("shows the listing and its group on the overview, edit form and roster", async () => {
    const { app, check, day } = await adminReadShop();
    const root = `/admin/listing/${day.id}`;
    await check(root, 7, "Day ticket", "Exhibition");
    await check(`${root}/edit`, 7, "Day ticket", "Exhibition", "Night ticket");
    await check(`${root}/attendees`, 5, "Day ticket", "Amy Visitor");
    await check(`${root}/questions`, 5, "Day ticket");
    await check(`${root}/attributes`, 5, "Day ticket");
    await check("/admin/calendar", 5, "Calendar", "Select a date");
    expect((await app.get("/admin/listing/999999/duplicate")).status).toBe(404);
  });

  it("shows only the selected day's answers but counts both days at check-in", async () => {
    const { api, fair, owner, question } = await openDailyFair(
      "Name",
      "listing",
    );
    const path = `/admin/listing/${fair.id}/attendees`;
    const check = checkAdminPage(owner);
    await check(path, 4, "Daily Fair");
    const response = await api.post(
      "/api/admin/attendees",
      datedBuyer(question, fair),
    );
    expect(response.status).toBe(201);
    await check(path, 5, "Dated Buyer", "Day 1", "Day 2");
    const first = await check(
      `${path}?date=${FAIR_DATES[0]}`,
      5,
      "Dated Buyer",
      "Day 1",
    );
    expect(first).toMatch(
      /href="\/admin\/listing\/\d+\/attendee\/\d+\/checkin/,
    );
    expect(first).not.toContain("Day 2");
    const empty = await check(`${path}?date=2027-01-03`, 4, "Daily Fair");
    expect(empty).not.toContain("Dated Buyer");
  });

  it("skips attendee lookups on an empty roster", async () => {
    const { check, night } = await adminReadShop();
    const root = `/admin/listing/${night.id}`;
    await check(root, 7, "Night ticket");
    const html = await check(`${root}/attendees`, 4, "Night ticket");
    expect(html).not.toContain("Amy Visitor");
  });
});
