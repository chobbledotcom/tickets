/**
 * Branch cover for the invite routes
 * GET /admin/users — the list, its invite link, and its flash message
 * GET /admin/users/new — the invite form
 * POST /admin/users — the invite itself
 *
 * Sits beside the story `@story:access.inviting-someone-to-help` and the
 * declarative form contracts: these own who may reach the invite pages, flash
 * and invite-link rendering, and the duplicate-username no-write guard.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { getAllUsers } from "#db/users.ts";
import { t } from "#i18n";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import {
  FLASH_TEST_ID,
  flashCookieHeader,
} from "#test-utils/assertions/redirect.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { expectHtmlResponse } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { TEST_ADMIN_USERNAME } from "#test-utils/internal.ts";
import { adminFormPost, adminGet, testCookie } from "#test-utils/session.ts";

describeWithEnv("server (multi-user admin)", { db: true }, () => {
  describe("who may reach the invite pages", () => {
    it("serves the invite form to the owner", async () => {
      await expectHtmlResponse(
        await adminGet("/admin/users/new"),
        200,
        "Invite User",
        'action="/admin/users"',
      );
    });
  });

  describe("what the list carries besides the people", () => {
    it("shows the one-time link the owner was just given", async () => {
      const response = await awaitTestRequest(
        `/admin/users?invite=${encodeURIComponent(
          "https://localhost/join/abc123",
        )}`,
        { cookie: await testCookie() },
      );
      await expectHtmlResponse(
        response,
        200,
        "https://localhost/join/abc123",
        "Invite link",
      );
    });

    it("shows a message left behind by an action on another page", async () => {
      const cookie = await testCookie();
      const response = await awaitTestRequest(
        `/admin/users?flash=${FLASH_TEST_ID}`,
        {
          cookie: `${cookie}; ${flashCookieHeader("User deleted successfully")}`,
        },
      );
      await expectHtmlResponse(
        response,
        200,
        "User deleted successfully",
        'class="success"',
      );
    });
  });

  describe("POST /admin/users", () => {
    it("refuses a username already in use, whatever role it asks for", async () => {
      // The story covers the owner meeting this refusal on the page; this one
      // pins that the check runs before anything is written, so an invite that
      // would have reserved the username leaves nothing behind.
      const before = (await getAllUsers()).length;
      const { response } = await adminFormPost("/admin/users", {
        adminLevel: "manager",
        username: TEST_ADMIN_USERNAME,
      });
      await expectFlashRedirect(
        "/admin/users/new",
        expect.stringContaining(t("error.username_taken")),
        false,
      )(response);
      expect((await getAllUsers()).length).toBe(before);
    });
  });
});
