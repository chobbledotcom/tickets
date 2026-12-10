/** Direct unit tests for settings-logistics.ts — the logistics agent CRUD and
 *  edit route whose afterWrite persists agent-user assignments. Integration
 *  tests in test/integration/server/logistics.test.ts exercise the same routes
 *  through the server; these are the mirror for mutation testing. */

import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { records } from "#db/record-table.ts";
import { agentUsers } from "#db/user-agents.ts";
import { activityMessages } from "#test-utils/activity-log.ts";
import {
  expectFlashRedirect,
  FLASH_TEST_ID,
  flashCookieHeader,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createAgentAssignedToFirstUser } from "#test-utils/db-helpers/logistics-agent-users.ts";
import { createLogisticsAgent } from "#test-utils/db-helpers/logistics-agents.ts";
import { awaitTestRequest } from "#test-utils/mocks.ts";
import { racedBy } from "#test-utils/record-queries.ts";
import { adminFormPost, adminGet, testCookie } from "#test-utils/session.ts";

describeWithEnv("settings-logistics", { db: true }, () => {
  it("shows a page flash that no form owns", async () => {
    const response = await awaitTestRequest(
      `/admin/settings?theme=bookings&flash=${FLASH_TEST_ID}`,
      {
        cookie: `${await testCookie()}; ${flashCookieHeader(
          "Page-wide logistics warning",
        )}`,
      },
    );
    const html = await response.text();
    assertStringIncludes(html, "Page-wide logistics warning");
    assertStringIncludes(html, "Add logistics agent");
  });

  it("leaves a form-owned flash to its form", async () => {
    const response = await awaitTestRequest(
      `/admin/settings?theme=bookings&form=logistics-agent-create&flash=${FLASH_TEST_ID}`,
      {
        cookie: `${await testCookie()}; ${flashCookieHeader(
          "Form-owned logistics warning",
        )}`,
      },
    );
    const html = await response.text();
    expect(html.split("Form-owned logistics warning").length - 1).toBe(1);
  });

  it("creates a logistics agent and shows it on the Logistics page", async () => {
    const { response } = await adminFormPost("/admin/logistics", {
      name: "Mirror Van",
    });

    await expectFlashRedirect(
      "/admin/settings?theme=bookings",
      "Logistics agent created",
    )(response);
    const html = await (
      await adminGet("/admin/settings?theme=bookings")
    ).text();
    assertStringIncludes(html, "Mirror Van");
  });

  it("edits an agent and renames it", async () => {
    const id = await createLogisticsAgent("Rename Me");

    const { response } = await adminFormPost(`/admin/logistics/${id}/edit`, {
      name: "Renamed",
    });

    await expectFlashRedirect(
      `/admin/logistics/${id}`,
      "Logistics agent updated",
    )(response);
    expect((await records.logistics_agents.find(id))!.name).toBe("Renamed");
  });

  it("the edit afterWrite persists assigned users", async () => {
    const { id, response, userId } =
      await createAgentAssignedToFirstUser("Assigned Van");

    await expectFlashRedirect(
      `/admin/logistics/${id}`,
      "Logistics agent updated",
    )(response);
    expect(await agentUsers.getIds(id)).toEqual([userId]);
  });

  it("the edit afterWrite drops unknown user ids", async () => {
    const id = await createLogisticsAgent("Unknown Id Van");

    const { response } = await adminFormPost(`/admin/logistics/${id}/edit`, {
      name: "Unknown Id Van",
      userIds: "99999",
    });
    await expectFlashRedirect(
      `/admin/logistics/${id}`,
      "Logistics agent updated",
    )(response);

    expect(await agentUsers.getIds(id)).toEqual([]);
  });

  it("the edit form pre-checks assigned users", async () => {
    const { id, userId } =
      await createAgentAssignedToFirstUser("Pre-check Van");

    const html = await (await adminGet(`/admin/logistics/${id}`)).text();

    expect(html).toMatch(new RegExp(`checked[^>]*value="${userId}"`));
  });

  it("an edit of a missing agent, or of one deleted mid-edit, answers 404 and logs nothing", async () => {
    const id = await createLogisticsAgent("Racing Van");
    const missing = await adminFormPost("/admin/logistics/99999/edit", {
      name: "Ghost",
    });
    const raced = await racedBy(
      () => records.logistics_agents.delete(id),
      () => adminFormPost(`/admin/logistics/${id}/edit`, { name: "Renamed" }),
    );

    expect([
      missing.response.status,
      raced.response.status,
      await activityMessages(),
    ]).toEqual([404, 404, ["Logistics agent 'Racing Van' created"]]);
  });

  it("deletes an agent and clears its references", async () => {
    const id = await createLogisticsAgent("Delete Me");
    const html = await (
      await adminGet(`/admin/logistics/${id}/actions`)
    ).text();
    assertStringIncludes(html, `/admin/logistics/${id}/delete`);

    const { response } = await adminFormPost(`/admin/logistics/${id}/delete`, {
      confirmIdentifier: "Delete Me",
    });

    await expectFlashRedirect(
      "/admin/settings?theme=bookings",
      "Logistics agent deleted",
    )(response);
    expect(await records.logistics_agents.find(id)).toBeNull();
  });

  it("deleting an agent clears its user assignments", async () => {
    const { id, userId } =
      await createAgentAssignedToFirstUser("Clear Users Agent");
    expect(await agentUsers.getIds(id)).toEqual([userId]);

    await adminFormPost(`/admin/logistics/${id}/delete`, {
      confirmIdentifier: "Clear Users Agent",
    });

    expect(await agentUsers.getIds(id)).toEqual([]);
  });
});
