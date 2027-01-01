/**
 * What the run sheet displays: the owner's Liquid templates, the template
 * link, and servicing events on the round.
 *
 * Split from `agent-deliveries.test.ts`, which owns the driver's actions.
 */

import { assert, assertStringIncludes } from "@std/assert";
import { it } from "@std/testing/bdd";
import { setAdminFeatureEnabled } from "#db/admin-features.ts";
import { settings } from "#db/settings.ts";
import { setLogisticsAssignments } from "#features/logistics/db.ts";
import { todayInTz } from "#shared/timezone/index.ts";
import {
  addItem,
  itemBody,
  link,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { testDate } from "#test-utils/dates.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  assignOwnerAgents,
  fetchDeliveriesHtml,
  makeTodayBooking,
  makeVan,
} from "#test-utils/deliveries.ts";
import { createServicingHold } from "#test-utils/servicing.ts";
import { createTestAgentSession } from "#test-utils/session.ts";
import { enableFeature, withSetting } from "#test-utils/settings.ts";

const TEMPLATE_SETTINGS_PATH = "/admin/logistics/run-sheet";

describeWithEnv("server (run sheet display)", { db: true }, () => {
  it("a servicing event with a logistics agent shows on the run sheet", async () => {
    // Servicing rows carry delivery legs, but the attendee lookup used to keep
    // only regular attendees, so a servicing job never reached the sheet.
    await enableFeature("logistics");
    const room = await stockRoom();
    const van = await makeVan("Van 9");
    await assignOwnerAgents([van]);
    const { id, listing } = await createServicingHold({
      date: testDate(todayInTz(settings.timezone)),
      durationDays: 1,
      name: "Boiler Service",
    });
    const unit = await addItem(
      room.api,
      itemBody(room, { name: "Boiler Kit", sku: "BLR-1" }),
    );
    await link(room.api, listing.id, unit, 1);
    await setLogisticsAssignments(
      id,
      false,
      new Map([
        [
          listing.id,
          {
            endAgentId: van,
            endTime: "17:00",
            startAgentId: van,
            startTime: "09:00",
          },
        ],
      ]),
    );

    const html = await fetchDeliveriesHtml();
    expectIncludesAll(html, ["Boiler Service", listing.name, "Drop-off"]);
    // A servicing event has no contact details or stock section.
    assert(!html.includes("delivery-phone"));
    assert(!html.includes('action="/admin/deliveries/stock"'));
    assert(!html.includes("<strong>Stock:</strong>"));
  });

  it("the owner's body template renders the day's bookings", async () => {
    await enableFeature("logistics");
    const van = await makeVan("Van 8");
    await assignOwnerAgents([van]);
    await makeTodayBooking(van, van);

    const html = await withSetting(
      {
        logistics_run_sheet_body:
          "<p>Own template: {% for booking in day.bookings %}{{ booking.name }}{% endfor %}</p>",
      },
      fetchDeliveriesHtml,
    );

    assertStringIncludes(html, "Own template: Alice");
    assert(!html.includes("<strong>Name:</strong>"));
  });

  it("the owner's heading template renders each day's heading", async () => {
    await enableFeature("logistics");
    const van = await makeVan("Van 7");
    await assignOwnerAgents([van]);
    await makeTodayBooking(van, van);

    const html = await withSetting(
      { logistics_run_sheet_heading: "{{ relative }} day" },
      fetchDeliveriesHtml,
    );

    expectIncludesAll(html, ["<h2>today day</h2>", "<h2>tomorrow day</h2>"]);
  });

  it("staff get the template link, and it goes when logistics is off", async () => {
    await enableFeature("logistics");
    assertStringIncludes(await fetchDeliveriesHtml(), TEMPLATE_SETTINGS_PATH);

    await setAdminFeatureEnabled("logistics", false);
    assert(
      !(await fetchDeliveriesHtml()).includes("settings-logistics-run-sheet"),
    );
    await enableFeature("logistics");
  });

  it("an agent sees no template link", async () => {
    const van = await makeVan("Van 6");
    const { cookie } = await createTestAgentSession({
      agentIds: [van],
      token: "a16",
      username: "agent16",
    });
    await makeTodayBooking(van, van);

    const response = await awaitTestRequest("/admin/deliveries", { cookie });
    assert(!(await response.text()).includes("settings-logistics-run-sheet"));
  });
});
