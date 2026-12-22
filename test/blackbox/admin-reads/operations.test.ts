import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import {
  addQuestion,
  FAIR_DATES,
  linesOnDates,
} from "#test/blackbox/bookings/discos.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import {
  addBooking,
  addedThrough,
  addListing,
  createdId,
  openShop,
} from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { assignOwnerAgents } from "#test-utils/deliveries.ts";
import { refundBookedOrder } from "#test-utils/ledger.ts";
import { createTestAgentSession } from "#test-utils/session.ts";
import { checkAdminPage } from "./shop.ts";

const [today, later] = FAIR_DATES;

const deliveryShop = async () => {
  const { api, app } = await openShop();
  const name = "West van";
  const van = await addedThrough(app, "/admin/logistics", () =>
    app.submit("/admin/logistics", { name }),
  );
  const hire = await addListing(api, {
    listing_type: "daily",
    max_attendees: 6,
    name: "Stage hire",
    uses_logistics: true,
  });
  const note = await addQuestion(app, "Access?", "booking", hire);
  const deliver = async (date: string, buyer: string) => {
    const id = await createdId(api, "/api/admin/attendees", "attendee", {
      answers: [{ freeText: `Gate for ${buyer}`, questionId: note }],
      lines: linesOnDates(hire, [date]),
      name: buyer,
    });
    const saved = await app.submit(`/admin/attendees/${id}/logistics`, {
      logisticsEnd: String(van),
      logisticsEndTime: "16:30",
    });
    expect(saved.status).toBe(302);
    return id;
  };
  const sam = await deliver(today, "Sam Reed");
  await deliver(later, "Pat Lane");
  return { api, check: checkAdminPage(app), sam, van };
};

describeWithEnv("daily operations reads", { db: true, triggers: true }, () => {
  it("shows the saved van and collection time and only names customers on the same day", async () => {
    const { api, check, sam } = await deliveryShop();
    const root = `/admin/attendees/${sam}`;
    await check(`${root}/edit`, 4, "Gate for Sam Reed", "Stage hire");
    const path = `${root}/logistics`;
    await check(path, 3, "West van", "16:30");
    const stall = await addListing(api, {
      listing_type: "daily",
      max_attendees: 4,
      name: "Cake stall",
    });
    await createdId(api, "/api/admin/attendees", "attendee", {
      lines: linesOnDates(stall, [today]),
      name: "Chris Wood",
    });
    const html = await check(path, 4, "Chris Wood", "Cake stall", "16:30");
    expect(html).not.toContain("Pat Lane");
  });

  it("shows fixed and daily bookings together and limits answers to the selected day and agent", async () => {
    using _clock = new FakeTime(`${today}T12:00:00Z`);
    const { api, check, van } = await deliveryShop();
    const show = await addListing(api, {
      date: `${today}T18:00:00Z`,
      max_attendees: 10,
      name: "Evening show",
      unit_price: 2500,
    });
    const customer = await addBooking(api, show, {
      name: "Kim Hill",
      payments: [{ amount: 2500 }],
    });
    await refundBookedOrder(customer, show.id);
    const day = `/admin/calendar?date=${today}`;
    const all = await check(
      day,
      4,
      "Kim Hill",
      "5/6",
      ">Refunded<",
      "Gate for Sam Reed",
      "West van",
    );
    expect(all).not.toContain("Pat Lane");
    const filtered = await check(
      `${day}&agent=${van}`,
      4,
      "Gate for Sam Reed",
      "5/6",
    );
    expect(filtered).not.toContain("Kim Hill");
    expect(filtered).not.toContain(">Refunded<");
    const unassigned = await check(`${day}&agent=none`, 4, "Kim Hill", "5/6");
    expect(unassigned).not.toContain("Gate for Sam Reed");
  });

  it("keeps drivers on their own dates and offers the date picker only to staff", async () => {
    using _clock = new FakeTime(`${today}T12:00:00Z`);
    const { check, van } = await deliveryShop();
    await assignOwnerAgents([van]);
    const future = `/admin/deliveries?date=${later}`;
    const picker = "Select a delivery date";
    const selected = await check(
      future,
      3,
      picker,
      "Pat Lane",
      "Stage hire",
      "West van",
      "16:30",
    );
    expect(selected).not.toContain("Sam Reed");
    await check(
      "/admin/deliveries?date=2027-01-06",
      2,
      picker,
      "No deliveries scheduled",
    );
    const { cookie } = await createTestAgentSession({ agentIds: [van] });
    const driver = checkAdminPage(createApp(inProcess, cookie));
    const pinned = await driver(future, 3, "Sam Reed", "Collection");
    expect(pinned).not.toContain("Pat Lane");
    expect(pinned).not.toContain(picker);
  });
});
