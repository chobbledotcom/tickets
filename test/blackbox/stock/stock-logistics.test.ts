import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { t } from "#i18n";
import { addDailyRig } from "#test/blackbox/bookings/edit-lines.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { addListing, createdId } from "#test/blackbox/seed.ts";
import { formToken, toggleFeature } from "#test/blackbox/settings.ts";
import { stockRoom } from "#test/blackbox/stock/items.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { makeVan } from "#test-utils/deliveries.ts";
import { createTestAgentSession } from "#test-utils/session.ts";
import { pageText } from "#test-utils/test-browser/parsing.ts";

describeWithEnv("Stock tab logistics strip", { db: true }, () => {
  it("shows drop-off and collection legs, unassigned state, and hides strip when not applicable", async () => {
    using _clock = new FakeTime("2026-12-18T09:00:00Z");
    const room = await stockRoom();
    const { api, app } = room;
    await toggleFeature(app, await formToken(app), "logistics", true);
    const vanA = await makeVan("Van A");
    const driverA = createApp(
      inProcess,
      (
        await createTestAgentSession({
          agentIds: [vanA],
          token: `drvlog${vanA}`,
          username: `driverlog_${vanA}`,
        })
      ).cookie,
    );
    const logisticsListing = await addDailyRig(api, "Logistics Rig", {
      uses_logistics: true,
    });
    const assignedOrder = await createdId(
      api,
      "/api/admin/attendees",
      "attendee",
      {
        lines: [
          {
            date: "2026-12-18",
            durationDays: 2,
            listingId: logisticsListing.id,
            quantity: 1,
          },
        ],
        name: "Assigned Customer",
      },
    );
    const logisticsPath = `/admin/attendees/${assignedOrder}/logistics`;
    const assigned = await app.submitPage(
      await app.get(logisticsPath),
      logisticsPath,
      {
        logisticsEnd: String(vanA),
        logisticsEndTime: "17:00",
        logisticsStart: String(vanA),
        logisticsStartTime: "09:00",
      },
    );
    expect(assigned.status).toBe(302);

    const marked = await driverA.submitPage(
      await driverA.get("/admin/deliveries"),
      "/admin/deliveries/mark",
      { done: "1", kind: "start" },
    );
    expect(marked.status).toBe(302);

    const stockTab = await app.get(`/admin/attendees/${assignedOrder}/stock`);
    expect(stockTab.status).toBe(200);
    expectIncludesAll(pageText(stockTab), [
      `${t("stock.logistics.dropoff")}:`,
      `${t("stock.logistics.collection")}:`,
      "18 Dec 26",
      "19 Dec 26",
      "09:00",
      "17:00",
      "Van A",
      t("stock.logistics.done"),
    ]);
    expect(stockTab.html).toContain(
      `href="/admin/attendees/${assignedOrder}/logistics"`,
    );

    const unassignedOrder = await createdId(
      api,
      "/api/admin/attendees",
      "attendee",
      {
        lines: [
          {
            date: "2026-12-20",
            durationDays: 1,
            listingId: logisticsListing.id,
            quantity: 1,
          },
        ],
        name: "Unassigned Customer",
      },
    );
    const unassignedTab = await app.get(
      `/admin/attendees/${unassignedOrder}/stock`,
    );
    expectIncludesAll(pageText(unassignedTab), [
      "20 Dec 26",
      t("stock.logistics.unassigned"),
    ]);
    expect(pageText(unassignedTab)).not.toContain(
      `(${t("stock.logistics.done")})`,
    );

    const plainListing = await addDailyRig(api, "Plain Rig", {
      uses_logistics: false,
    });
    const plainOrder = await createdId(
      api,
      "/api/admin/attendees",
      "attendee",
      {
        lines: [
          {
            date: "2026-12-20",
            durationDays: 1,
            listingId: plainListing.id,
            quantity: 1,
          },
        ],
        name: "Plain Customer",
      },
    );
    expect(
      (await app.get(`/admin/attendees/${plainOrder}/stock`)).html,
    ).not.toContain("stock-logistics");

    const undatedListing = await addListing(api, {
      max_attendees: 10,
      name: "Undated Logistics",
      uses_logistics: true,
    });
    const undatedOrder = await createdId(
      api,
      "/api/admin/attendees",
      "attendee",
      {
        lines: [{ listingId: undatedListing.id, quantity: 1 }],
        name: "Undated Customer",
      },
    );
    const undatedTab = await app.get(`/admin/attendees/${undatedOrder}/stock`);
    expectIncludesAll(pageText(undatedTab), [
      `${t("stock.logistics.dropoff")}:`,
      `${t("stock.logistics.collection")}:`,
      t("stock.logistics.unassigned"),
    ]);
    expect(pageText(undatedTab)).not.toContain("18 Dec 26");
  });

  it("omits the logistics strip when logistics is off", async () => {
    using _clock = new FakeTime("2026-12-18T09:00:00Z");
    const { api, app } = await stockRoom();
    const plain = await addDailyRig(api, "No Log Daily");
    const order = await createdId(api, "/api/admin/attendees", "attendee", {
      lines: [
        {
          date: "2026-12-18",
          durationDays: 1,
          listingId: plain.id,
          quantity: 1,
        },
      ],
      name: "Off Log",
    });
    expect(
      (await app.get(`/admin/attendees/${order}/stock`)).html,
    ).not.toContain("stock-logistics");
  });
});
