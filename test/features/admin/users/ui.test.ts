import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { getAllActivityLog } from "#test-utils/activity-log.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  adminFormPost,
  adminGet,
  createTestManagerSession,
} from "#test-utils/session.ts";

describeWithEnv("server (multi-user admin)", { db: true }, () => {
  describe("navigation", () => {
    it("owner sees all nav links", async () => {
      const response = await adminGet("/admin/");
      const html = await response.text();
      expectIncludesAll(html, ["Settings", "Users"]);
    });

    it("manager does not see owner-only nav links", async () => {
      const cookie = await createTestManagerSession(
        "navmgr-session",
        "navmanager",
      );
      const dashboardResponse = await awaitTestRequest("/admin/", { cookie });
      const html = await dashboardResponse.text();
      assert(!html.includes("Settings"));
      assert(!html.includes("Users"));
    });

    it("manager sees log nav link", async () => {
      const cookie = await createTestManagerSession(
        "navmgr-log-session",
        "navmanagerlog",
      );
      const dashboardResponse = await awaitTestRequest("/admin/", { cookie });
      const html = await dashboardResponse.text();
      assertStringIncludes(html, "/admin/log");
    });
  });

  describe("audit logging", () => {
    it("logs activity when user is deleted", async () => {
      await adminFormPost("/admin/users", {
        adminLevel: "manager",
        username: "auditdelete",
      });

      await adminFormPost("/admin/users/2/delete", {
        confirmIdentifier: "auditdelete",
      });

      const logs = await getAllActivityLog();
      expect(
        logs.some((l) => l.message.includes("User 'auditdelete' deleted")),
      ).toBe(true);
    });
  });
});
