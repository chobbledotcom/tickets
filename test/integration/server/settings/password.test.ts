/**
 * Tests for the owner password change route
 * POST /admin/settings (currentPassword / newPassword / newPasswordConfirm)
 *
 * Sits beside the story `@story:access.changing-the-owners-password` and the
 * declarative form contracts (required, length, and mismatch rules). These own
 * credential verification, session cookie clearing, activity logging, and
 * corrupted data-key failure handling.
 */

import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { invalidateUsersCache } from "#db/users.ts";
import { getSessionCookieName } from "#shared/cookies.ts";
import { setDemoModeForTest } from "#shared/demo/mode.ts";
import { getAllActivityLog } from "#test-utils/activity-log.ts";
import { expectFlash } from "#test-utils/assertions/redirect.ts";
import { expectRedirect } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { TEST_ADMIN_PASSWORD } from "#test-utils/internal.ts";
import { adminFormPost, reloginAsAdmin } from "#test-utils/session.ts";

describeWithEnv("server (admin settings)", { db: true }, () => {
  afterEach(() => {
    setDemoModeForTest(false);
  });

  describe("POST /admin/settings", () => {
    for (const currentPassword of ["wrongpassword", "x".repeat(501)]) {
      it(`verifies a ${currentPassword.length}-character current password before it refuses the change`, async () => {
        const { response } = await adminFormPost("/admin/settings", {
          currentPassword,
          newPassword: "newpassword123",
          newPasswordConfirm: "newpassword123",
        });
        expect(response.status).toBe(302);
        expectFlash(response, "Current password is incorrect", false);
      });
    }

    it("clears the session and records the change in the activity log", async () => {
      const { response } = await adminFormPost("/admin/settings", {
        currentPassword: TEST_ADMIN_PASSWORD,
        newPassword: "newpassword123",
        newPasswordConfirm: "newpassword123",
      });

      // The change signs every window out: the session cookie is cleared.
      expect(response.status).toBe(302);
      expectRedirect(response, "/admin");
      expectFlash(response, expect.stringContaining("Password changed"));
      const sessionCookie = response.headers
        .getSetCookie()
        .find((c) => c.startsWith(`${getSessionCookieName()}=`));
      assertStringIncludes(sessionCookie ?? "", "Max-Age=0");

      // Changing the password deletes existing sessions; re-authenticate
      // with the new one so the owner-key log can be read back.
      await reloginAsAdmin("newpassword123");
      const logs = await getAllActivityLog();
      expect(logs.some((l) => l.message.includes("Password changed"))).toBe(
        true,
      );
    });

    it("returns error when password update fails", async () => {
      // Corrupt the wrapped_data_key so updateUserPassword fails to unwrap it
      const { getDb } = await import("#db/client.ts");
      await getDb().execute(
        sql`UPDATE users SET wrapped_data_key = ${"corrupted-key-data"}`,
      );
      invalidateUsersCache();

      const { response } = await adminFormPost("/admin/settings", {
        currentPassword: TEST_ADMIN_PASSWORD,
        newPassword: "newpassword123",
        newPasswordConfirm: "newpassword123",
      });
      expect(response.status).toBe(302);
      expectFlash(
        response,
        expect.stringContaining("Failed to update password"),
        false,
      );
    });
  });
});
