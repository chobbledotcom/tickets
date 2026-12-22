import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FAIR_DATES, linesOnDates } from "#test/blackbox/bookings/discos.ts";
import {
  addBooking,
  addListing,
  createdId,
  openShop,
} from "#test/blackbox/seed.ts";
import { redirectOf } from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { cloneTestBookings } from "#test-utils/db-helpers/attendee-seeding.ts";
import { checkAdminPage } from "./shop.ts";

describeWithEnv("email compose reads", { db: true, triggers: true }, () => {
  it("keeps the audience, day and attendee when the owner loads a template", async () => {
    const { api, app } = await openShop();
    const check = checkAdminPage(app);
    const path = "/admin/emails";
    const saved = await app.submit(
      path,
      { body: "Read the timetable", subject: "Van schedule" },
      `${path}/templates`,
    );
    const to = new URL(redirectOf(saved), "http://localhost");
    const template = to.searchParams.get("template");
    const hire = await addListing(api, {
      listing_type: "daily",
      max_attendees: 5,
      name: "Van hire",
    });
    const [first, last] = FAIR_DATES;
    await createdId(api, "/api/admin/attendees", "attendee", {
      email: "sam@example.com",
      lines: linesOnDates(hire, [first]),
      name: "Sam",
      ticketToken: "van-hire-ticket",
    });
    const listing = `${path}?listing=${hire.id}`;
    await check(
      listing,
      2,
      "Customers of Van hire",
      "<strong>1</strong> customer.",
    );
    await createdId(api, "/api/admin/attendees", "attendee", {
      lines: linesOnDates(hire, [last]),
      name: "Pat",
    });
    const pair = "<strong>2</strong> customers.";
    const plain = await check(
      path,
      2,
      'selected value="active"',
      pair,
      "Van schedule",
    );
    expect(plain).not.toContain("Read the timetable");
    await check(`${path}?audience=all`, 2, 'selected value="all"', pair);
    await check(listing, 2, "Customers of Van hire", pair, "Van schedule");
    expect((await app.get(`${listing}&day=${last}`)).status).toBe(404);
    await check(
      `${listing}&day=${first}&template=${template}`,
      2,
      `name="day" type="hidden" value="${first}"`,
      "<strong>1</strong> customer.",
      'value="Van schedule"',
      "Read the timetable",
    );
    await check(
      `${path}?attendee=van-hire-ticket&template=${template}`,
      2,
      "Email an attendee",
      "sam@example.com",
      "Read the timetable",
    );
  });

  it("continues past a full page of blanks without taking an address from another listing", async () => {
    const { api, app } = await openShop();
    const course = await addListing(api, { max_attendees: 120, name: "Art" });
    const id = await createdId(api, "/api/admin/attendees", "attendee", {
      lines: [{ listingId: course.id, quantity: 1 }],
      name: "No email",
    });
    await cloneTestBookings(
      id,
      Array.from({ length: 99 }, (_, n) => `art-${n}`),
    );
    const next = await addListing(api, { max_attendees: 5, name: "Music" });
    await addBooking(api, next, { name: "Other customer" });
    const path = `/admin/emails?listing=${course.id}`;
    const actions = `/admin/listing/${course.id}/actions`;
    const check = checkAdminPage(app);
    expect((await app.get(path)).status).toBe(404);
    expect(await check(actions, 3, "Art")).not.toContain(path);
    await addBooking(api, course, { name: "First address" });
    await check(actions, 3, `href="${path}"`);
    await check(path, 3, "Customers of Art", "<strong>101</strong> customers.");
  });
});
