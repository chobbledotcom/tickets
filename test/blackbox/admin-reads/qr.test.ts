import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import {
  addAnswerApi,
  createQuestionApi,
} from "#test/blackbox/questions/support.ts";
import { selectChoices } from "#test/blackbox/record-pages.ts";
import { addListing } from "#test/blackbox/seed.ts";
import { seedHoliday } from "#test/blackbox/shop-subjects.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminReadShop } from "./shop.ts";

const wednesdays = {
  bookable_days: ["Wednesday" as const],
  fields: "",
  listing_type: "daily" as const,
  max_attendees: 10,
  maximum_days_after: 30,
  minimum_days_before: 0,
};

const dates = (html: string) =>
  selectChoices(html, "date").map(([date]) => date);

const january = ["2031-01-01", "2031-01-08", "2031-01-15", "2031-01-22"];
const direct = "(this is the case)";
const indirect = "(this is not the case)";

describeWithEnv("Order QR code reads", { db: true, triggers: true }, () => {
  it("skips holidays and says when the buyer can go straight to payment", async () => {
    using _clock = new FakeTime("2030-12-24T12:00:00Z");
    const { api, app, check, night } = await adminReadShop();
    const daily = await addListing(api, { ...wednesdays, name: "No fields" });
    const contact = await addListing(api, {
      ...wednesdays,
      fields: "email",
      name: "Ask email",
    });
    await seedHoliday(api, "Winter break");
    const path = `/admin/listing/${daily.id}/qr`;
    const available = ["", ...january];
    const plain = await check(path, 2, "No fields", direct);
    expect(dates(plain)).toEqual(available);
    const email = await check(
      `/admin/listing/${contact.id}/qr`,
      2,
      "Ask email",
      indirect,
    );
    expect(dates(email)).toEqual(available);
    const standard = await check(
      `/admin/listing/${night.id}/qr`,
      2,
      "Night ticket",
      indirect,
    );
    expect(standard).not.toContain('name="date"');

    const question = await createQuestionApi(api, {
      assign_all: true,
      display_type: "radio",
      text: "Which room?",
    });
    await check(path, 2, direct);
    await addAnswerApi(api, question.id, "Gallery");
    await check(path, 2, indirect);

    const off = await api.post(
      `/api/admin/listings/${daily.id}/deactivate`,
      {},
    );
    expect(off.status).toBe(200);
    const closed = await app.get(path);
    expect(closed.status).toBe(404);
    expect(closed.html).not.toContain('name="date"');
  });

  it("keeps only the workshop dates when the other child's group fills", async () => {
    using _clock = new FakeTime("2030-12-24T12:00:00Z");
    const { api, app, check, group } = await adminReadShop();
    const child = await addListing(api, { ...wednesdays, name: "Workshop" });
    const tour = await addListing(api, {
      fields: "",
      group_ids: [group],
      max_attendees: 10,
      name: "Gallery tour",
    });
    const parent = await addListing(api, {
      ...wednesdays,
      bookable_days: ["Wednesday", "Friday"],
      child_listing_ids: [child.id, tour.id],
      name: "Day pass",
    });
    const path = `/admin/listing/${parent.id}/qr`;
    const friday = "2030-12-27";
    expect(dates((await app.get(path)).html)).toContain(friday);
    const saved = await api.put(`/api/admin/groups/${group}`, {
      max_attendees: 1,
    });
    expect(saved.status).toBe(200);
    const page = await check(path, 3, "Day pass", direct);
    const available = ["", "2030-12-25", ...january];
    expect(dates(page)).toEqual(available);
    const refused = await app.submit(path, { date: friday, quantity: "1" });
    expect(refused.html).toContain("Please select a valid date");
    expect(dates(refused.html)).toEqual(available);
    const refresh = `${path}.json?quantity=1&date=`;
    expect((await app.get(`${refresh}${friday}`)).status).toBe(400);
    expect((await app.get(`${refresh}2031-01-01`)).status).toBe(200);
    expect((await app.get(`/admin/listing/${child.id}/qr`)).status).toBe(404);
  });
});
