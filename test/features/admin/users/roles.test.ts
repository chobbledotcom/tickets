import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { getDb } from "#db/client.ts";
import { createSession } from "#db/sessions.ts";
import { sql } from "#db/sql.ts";
import { invalidateUsersCache } from "#db/users.ts";
import { handleRequest } from "#routes";
import { getSessionCookieName } from "#shared/cookies.ts";
import {
  assertAdminHtmlWithCookie,
  expectFlashRedirect,
  expectHtmlResponse,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  TEST_ADMIN_PASSWORD,
  TEST_ADMIN_USERNAME,
} from "#test-utils/internal.ts";
import { awaitTestRequest, mockRequest } from "#test-utils/mocks.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import {
  adminFormPost,
  adminGet,
  createTestManagerSession,
} from "#test-utils/session.ts";

describeWithEnv("server (multi-user admin)", { db: true }, () => {
  describe("role enforcement", () => {
    test("owner user can access settings page", async () => {
      const response = await adminGet("/admin/settings");
      expect(response.status).toBe(200);
    });

    test("owner user can access sessions page", async () => {
      const response = await adminGet("/admin/sessions");
      expect(response.status).toBe(200);
    });

    test("owner user can access users page", async () => {
      const response = await adminGet("/admin/users");
      await expectHtmlResponse(response, 200, "Users", TEST_ADMIN_USERNAME);
    });

    test("manager user can access dashboard", async () => {
      const cookie = await createTestManagerSession(
        "mgr-dash-session",
        "dashmanager",
      );
      await assertAdminHtmlWithCookie("/admin/", cookie, "Listings");
    });
  });

  describe("session with deleted user", () => {
    test("session with nonexistent user_id is rejected", async () => {
      await createSession(
        "orphan-session",
        "orphan-csrf",
        Date.now() + 3600000,
        null,
        999,
      );

      const response = await awaitTestRequest("/admin/", {
        cookie: `${getSessionCookieName()}=orphan-session`,
      });
      // If the session's user no longer exists, GET /admin/ renders the
      // login page with HTTP 200 instead of redirecting.
      expect(response.status).toBe(200);
      const html = await response.text();
      assertStringIncludes(html, "Login");
    });
  });

  describe("settings updateUserPassword failure", () => {
    test("password change returns 500 when wrapped_data_key is corrupted", async () => {
      await getDb().execute(
        sql`UPDATE users SET wrapped_data_key = 'corrupted_key' WHERE id = 1`,
      );
      invalidateUsersCache();

      const { response } = await adminFormPost("/admin/settings", {
        currentPassword: TEST_ADMIN_PASSWORD,
        newPassword: "newpassword123",
        newPasswordConfirm: "newpassword123",
      });
      await expectFlashRedirect(
        "/admin/settings?form=settings-password#settings-password",
        expect.stringContaining("Failed to update password"),
        false,
      )(response);
    });
  });

  describe("settings user not found", () => {
    test("password change redirects to login when user is deleted mid-request", async () => {
      await getDb().execute(sql`DELETE FROM users WHERE id = 1`);
      invalidateUsersCache();

      const { response } = await adminFormPost("/admin/settings", {
        currentPassword: TEST_ADMIN_PASSWORD,
        newPassword: "newpassword123",
        newPasswordConfirm: "newpassword123",
      });
      // If the user is deleted during the request, the password change
      // redirects to the login page at /admin. A POST is not navigable after
      // login, so it carries no return target.
      expect(response.headers.get("location")).toBe("/admin");
    });
  });

  describe("utils.ts edge cases", () => {
    test("withAuth JSON + owner role returns 403 JSON for manager", async () => {
      const cookie = await createTestManagerSession(
        "mgr-json-session",
        "jsonmanager",
      );
      const setupResponse = await handleRequest(
        mockRequest("/admin/", {
          headers: { cookie },
        }),
      );
      expect(setupResponse.status).toBe(200);

      const { withAuth } = await import("#routes/auth.ts");
      const { jsonResponse } = await import("#routes/response.ts");

      const response = await withRequestContext(async () => {
        const { signCsrfToken } = await import("#shared/csrf.ts");
        const signedCsrf = await signCsrfToken();
        return withAuth(
          mockRequest("/test", {
            headers: {
              "content-type": "application/json",
              cookie,
              "x-csrf-token": signedCsrf,
            },
            method: "POST",
          }),
          { body: "json", role: "owner" },
          () => jsonResponse({ status: "ok" }),
        );
      });
      expect(response.status).toBe(403);
      const body = await response.json();
      expect(body.error).toBe("Forbidden");
    });
  });
});
