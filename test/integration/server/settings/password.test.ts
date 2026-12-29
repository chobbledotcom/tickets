/**
 * Tests for the owner password change route
 * POST /admin/settings (current_password / new_password / new_password_confirm)
 *
 * Sits beside the story `@story:access.changing-the-owners-password`: the
 * story owns the journey through the rendered settings form, so these own
 * the branch cover and the requests only a crafted POST can make — a CSRF
 * token attack, missing fields a browser would refuse to send, a too-short
 * password the browser's own minlength rule blocks, and a corrupted data key
 * forcing the update itself to fail.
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
    it("rejects missing required fields", async () => {
      const { response } = await adminFormPost("/admin/settings", {
        currentPassword: "",
        newPassword: "",
        newPasswordConfirm: "",
      });
      expect(response.status).toBe(302);
      expectFlash(response, expect.stringContaining("required"), false);
    });

    it("checks required fields before length, then length before a mismatch", async () => {
      for (const [confirmation, error] of [
        ["", "Confirm new password is required"],
        ["1234567", "New password must be at least 8 characters"],
        ["different", "New password must be at least 8 characters"],
      ] as const) {
        const { response } = await adminFormPost("/admin/settings", {
          currentPassword: "wrongpassword",
          newPassword: "1234567",
          newPasswordConfirm: confirmation,
        });
        expect(response.status).toBe(302);
        expectFlash(response, error, false);
      }
    });

    it("rejects a new password past the input length", async () => {
      // The chosen credential is capped at the input length server-side, the
      // same limit the browser's maxlength rule offers.
      const { response } = await adminFormPost("/admin/settings", {
        currentPassword: TEST_ADMIN_PASSWORD,
        newPassword: "p".repeat(251),
        newPasswordConfirm: "p".repeat(251),
      });
      expect(response.status).toBe(302);
      expectFlash(
        response,
        expect.stringContaining("250 characters or fewer"),
        false,
      );
    });

    it("checks an over-long current password instead of refusing it by length", async () => {
      // Regression: when the free-text default capped password inputs, a
      // current password longer than 250 characters failed FIELD validation
      // with the length message, so an owner whose existing credential ran
      // long could never reach the real check — locking the account out of
      // the change form. The credential being CHECKED stays uncapped, so the
      // wrong-password refusal (not a length message) is what surfaces here.
      const { response } = await adminFormPost("/admin/settings", {
        currentPassword: "x".repeat(501),
        newPassword: "newpassword123",
        newPasswordConfirm: "newpassword123",
      });
      expect(response.status).toBe(302);
      expectFlash(
        response,
        expect.stringContaining("Current password is incorrect"),
        false,
      );
    });

    it("rejects incorrect current password", async () => {
      const { response } = await adminFormPost("/admin/settings", {
        currentPassword: "wrongpassword",
        newPassword: "newpassword123",
        newPasswordConfirm: "newpassword123",
      });
      expect(response.status).toBe(302);
      expectFlash(
        response,
        expect.stringContaining("Current password is incorrect"),
        false,
      );
    });

    it("rejects mismatched passwords", async () => {
      const { response } = await adminFormPost("/admin/settings", {
        currentPassword: TEST_ADMIN_PASSWORD,
        newPassword: "newpassword123",
        newPasswordConfirm: "x",
      });
      expect(response.status).toBe(302);
      expectFlash(response, "New passwords do not match", false);
    });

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
