/** Direct unit tests for settings-logistics.ts — the logistics agent CRUD and
 *  edit route whose afterWrite persists agent-user assignments. Integration
 *  tests in test/integration/server/logistics.test.ts exercise the same routes
 *  through the server; these are the mirror for mutation testing. */

import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { records } from "#db/record-table.ts";
import { agentUsers } from "#db/user-agents.ts";
import { activityMessages } from "#test-utils/activity-log.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import {
  FLASH_TEST_ID,
  flashCookieHeader,
} from "#test-utils/assertions/redirect.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createAgentAssignedToFirstUser } from "#test-utils/db-helpers/logistics-agent-users.ts";
import { createLogisticsAgent } from "#test-utils/db-helpers/logistics-agents.ts";
import { racedBy } from "#test-utils/record-queries.ts";
import { adminFormPost, adminGet, testCookie } from "#test-utils/session.ts";
import { useFeatures } from "#test-utils/settings.ts";

describeWithEnv("settings-logistics", { db: true }, () => {
  it("returns 404 for logistics pages when the feature is off", async () => {
    expect((await adminGet("/admin/logistics")).status).toBe(404);
    expect((await adminGet("/admin/logistics/run-sheet")).status).toBe(404);
    expect(
      (await adminFormPost("/admin/logistics", { name: "Blocked Van" }))
        .response.status,
    ).toBe(404);
  });

  describe("when the feature is on", () => {
    useFeatures("logistics");

    it("shows the run sheet template tab when the feature is on", async () => {
      const response = await adminGet("/admin/logistics/run-sheet");
      expect(response.status).toBe(200);
      const html = await response.text();
      assertStringIncludes(html, 'class="entity-tabs"');
      assertStringIncludes(html, 'href="/admin/logistics"');
      assertStringIncludes(html, 'href="/admin/logistics/run-sheet"');
      assertStringIncludes(html, 'id="settings-logistics-run-sheet"');
    });

    it("shows a page flash that no form owns", async () => {
      const response = await awaitTestRequest(
        `/admin/logistics?flash=${FLASH_TEST_ID}`,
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
        `/admin/logistics?form=logistics-agent-create&flash=${FLASH_TEST_ID}`,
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
        "/admin/logistics",
        "Logistics agent created",
      )(response);
      const html = await (await adminGet("/admin/logistics")).text();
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
        () => records.logistics_agents.remove(id),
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

      const { response } = await adminFormPost(
        `/admin/logistics/${id}/delete`,
        {
          confirmIdentifier: "Delete Me",
        },
      );

      await expectFlashRedirect(
        "/admin/logistics",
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
});
