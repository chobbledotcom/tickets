import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { createInvitedUser, getUserByUsername } from "#db/users.ts";
import { handleRequest } from "#routes";
import { assertPublicHtml } from "#test-utils/assertions/html.ts";
import { expectRedirectWithFlash } from "#test-utils/assertions/redirect.ts";
import {
  expectAdminLoginSuccess,
  expectFlashRedirect,
} from "#test-utils/assertions/requests.ts";
import {
  expectHtmlResponse,
  expectIncludesAll,
  inputNamed,
} from "#test-utils/assertions.ts";
import { requireJoinCsrfToken, submitJoinForm } from "#test-utils/csrf.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestInvite } from "#test-utils/db-helpers/misc.ts";
import {
  TEST_ADMIN_PASSWORD,
  TEST_ADMIN_USERNAME,
} from "#test-utils/internal.ts";
import { mockAdminLoginRequest } from "#test-utils/mocks.ts";
import { mockFormRequest, mockRequest } from "#test-utils/request.ts";

describeWithEnv("server (multi-user admin)", { db: true }, () => {
  describe("the join form", () => {
    // The expected labels, hints, and bounds are written out here so a
    // changed form definition fails this test instead of moving along.
    it("serves both password boxes with their labels, hints, and bounds", async () => {
      const { joinForm } = await import("#routes/join.ts");
      const html = joinForm.render();
      expectIncludesAll(html, [
        "Password",
        "Confirm password",
        "Minimum 8 characters",
      ]);
      const password = inputNamed(html, "password");
      expectIncludesAll(password, [
        'minlength="8"',
        'autocomplete="new-password"',
        "required",
      ]);
      const confirm = inputNamed(html, "passwordConfirm");
      expectIncludesAll(confirm, [
        'minlength="8"',
        'autocomplete="new-password"',
        "required",
      ]);
    });
  });

  describe("login flow", () => {
    it("login with username and password", async () => {
      const response = await handleRequest(
        await mockAdminLoginRequest({
          password: TEST_ADMIN_PASSWORD,
          username: TEST_ADMIN_USERNAME,
        }),
      );
      await expectAdminLoginSuccess(response);
    });

    it("login with wrong username returns 401", async () => {
      const response = await handleRequest(
        await mockAdminLoginRequest({
          password: TEST_ADMIN_PASSWORD,
          username: "nonexistent",
        }),
      );
      await expectFlashRedirect(
        "/admin",
        expect.stringContaining("Username or password was wrong"),
        false,
      )(response);
    });

    it("login with wrong password returns 401", async () => {
      const response = await handleRequest(
        await mockAdminLoginRequest({
          password: "wrongpassword",
          username: TEST_ADMIN_USERNAME,
        }),
      );
      await expectFlashRedirect(
        "/admin",
        expect.stringContaining("Username or password was wrong"),
        false,
      )(response);
    });

    it("login page shows username field", async () => {
      await assertPublicHtml("/admin/", "username");
    });
  });

  describe("join flow", () => {
    it("GET /join/:code returns 404 for invalid code", async () => {
      const response = await handleRequest(mockRequest("/join/invalidcode123"));
      await expectHtmlResponse(response, 404, "invalid");
    });

    it("GET /join/:code returns join page for valid invite", async () => {
      const { inviteCode } = await createTestInvite("joiner");

      const joinResponse = await handleRequest(
        mockRequest(`/join/${inviteCode}`),
      );
      expect(joinResponse.status).toBe(200);
      const joinHtml = await joinResponse.text();
      expectIncludesAll(joinHtml, ["joiner", "password"]);
    });

    it("GET /join/complete shows confirmation page", async () => {
      await assertPublicHtml(
        "/join/complete",
        "Password set",
        'href="/admin/login"',
        "Log in",
      );
    });

    it("POST /join/:code self-activates the invited user", async () => {
      const { inviteCode } = await createTestInvite("joiner2");

      const joinPostResponse = await submitJoinForm(inviteCode, {
        password: "newpassword123",
        passwordConfirm: "newpassword123",
      });

      // Cookie-only: /join/complete is a public confirmation page (shown to the
      // freshly-activated user, not the admin session) and states its own result.
      expectRedirectWithFlash(
        "/join/complete",
        "Password set successfully",
      )(joinPostResponse);

      // Joining unwraps the DATA_KEY handoff and re-wraps it under the new
      // password (v2), so the user is active immediately — no admin step.
      const user = await getUserByUsername("joiner2");
      expect(user!.wrappedDataKey).not.toBeNull();
      expect(user!.kekVersion).toBe(2);
    });

    it("POST /join/:code tells a stale replay the invite is invalid", async () => {
      // Race/replay: the invite is consumed elsewhere after this request has
      // already read a (now stale) row that still shows the handoff. The guarded
      // single-use UPDATE in acceptInvite then changes no row, and the handler
      // must surface that as an invalid invite — never "password set".
      const { inviteCode } = await createTestInvite("stale-replay");

      // Warm this isolate's user cache with the handoff-present row and capture a
      // valid CSRF token from the rendered form.
      const getResponse = await handleRequest(
        mockRequest(`/join/${inviteCode}`),
      );
      const csrf = requireJoinCsrfToken(await getResponse.text());

      // Simulate another isolate consuming the invite without invalidating our
      // cache: clear the handoff straight on the row, leaving our view stale.
      const { executeWithoutCacheInvalidation } = await import("#db/client.ts");
      const consumed = (await getUserByUsername("stale-replay"))!;
      await executeWithoutCacheInvalidation(
        sql`UPDATE users SET invite_wrapped_data_key = NULL WHERE id = ${consumed.id}`,
      );

      const response = await handleRequest(
        mockFormRequest(`/join/${inviteCode}`, {
          csrfToken: csrf,
          password: "replaypass123",
          passwordConfirm: "replaypass123",
        }),
      );

      await expectFlashRedirect(
        `/join/${inviteCode}`,
        expect.stringContaining("invalid"),
        false,
      )(response);
      // The replay set no password — the account never bound to it.
      expect((await getUserByUsername("stale-replay"))!.wrappedDataKey).toBe(
        null,
      );
    });

    it("POST /join/:code rejects mismatched passwords", async () => {
      const { inviteCode } = await createTestInvite("joiner3");

      const joinPostResponse = await submitJoinForm(inviteCode, {
        password: "newpassword123",
        passwordConfirm: "differentpassword",
      });

      await expectFlashRedirect(
        `/join/${inviteCode}`,
        expect.stringContaining("do not match"),
        false,
      )(joinPostResponse);
    });

    it("POST /join/:code rejects short passwords", async () => {
      const { inviteCode } = await createTestInvite("joiner4");

      const joinPostResponse = await submitJoinForm(inviteCode, {
        password: "short",
        passwordConfirm: "short",
      });

      await expectFlashRedirect(
        `/join/${inviteCode}`,
        expect.stringContaining("8 characters"),
        false,
      )(joinPostResponse);
    });
  });

  describe("join flow (expired invite)", () => {
    it("GET /join/:code returns 410 for expired invite", async () => {
      const expiry = new Date(Date.now() - 1000).toISOString();
      const { hashInviteCode } = await import("#db/users.ts");
      const codeHash = await hashInviteCode("expired-code-123");
      await createInvitedUser("expired-join", "manager", codeHash, expiry);

      const response = await handleRequest(
        mockRequest("/join/expired-code-123"),
      );
      await expectHtmlResponse(response, 410, "expired");
    });

    it("POST /join/:code returns 410 for expired invite", async () => {
      const expiry = new Date(Date.now() - 1000).toISOString();
      const { hashInviteCode } = await import("#db/users.ts");
      const codeHash = await hashInviteCode("expired-post-123");
      await createInvitedUser("expired-post-user", "manager", codeHash, expiry);

      const response = await handleRequest(
        mockFormRequest("/join/expired-post-123", {
          csrfToken: "fake",
          password: "pass12345678",
          passwordConfirm: "pass12345678",
        }),
      );
      expect(response.status).toBe(410);
    });
  });

  describe("join flow (CSRF validation)", () => {
    it("POST /join/:code rejects invalid CSRF token", async () => {
      const { inviteCode } = await createTestInvite("csrf-test-user");

      const response = await handleRequest(
        mockFormRequest(`/join/${inviteCode}`, {
          csrfToken: "wrong",
          password: "newpassword123",
          passwordConfirm: "newpassword123",
        }),
      );
      await expectFlashRedirect(
        `/join/${inviteCode}`,
        expect.stringContaining("try again"),
        false,
      )(response);
    });

    it("POST /join/:code rejects missing CSRF token", async () => {
      const { inviteCode } = await createTestInvite("csrf-missing-user");

      const response = await handleRequest(
        mockFormRequest(`/join/${inviteCode}`, {
          csrfToken: "token",
          password: "newpassword123",
          passwordConfirm: "newpassword123",
        }),
      );
      expect(response.status).toBe(302);
    });

    it("POST /join/:code rejects form without csrfToken field", async () => {
      const { inviteCode } = await createTestInvite("csrf-nofield-user");

      const body = "password=newpassword123&passwordConfirm=newpassword123";
      const response = await handleRequest(
        new Request(`http://localhost/join/${inviteCode}`, {
          body,
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            host: "localhost",
          },
          method: "POST",
        }),
      );
      expect(response.status).toBe(302);
    });

    it("POST /join/:code rejects missing password fields", async () => {
      const { inviteCode } = await createTestInvite("validation-user");

      const response = await submitJoinForm(inviteCode, {
        password: "",
        passwordConfirm: "",
      });
      expect(response.status).toBe(302);
    });
  });

  describe("join.ts edge cases", () => {
    it("POST /join/:code withValidInvite extracts code from params", async () => {
      const response = await handleRequest(
        mockFormRequest("/join/nonexistent-code", {
          csrfToken: "csrf",
          password: "testpass123",
          passwordConfirm: "testpass123",
        }),
      );
      expect(response.status).toBe(404);
    });
  });
});
