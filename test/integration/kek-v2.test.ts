import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { encrypt } from "#crypto/encryption.ts";
import { hmacHash } from "#crypto/hashing.ts";
import {
  deriveKEK,
  deriveKEKFromPassword,
  unwrapKey,
  wrapKeyWithToken,
} from "#crypto/keys.ts";
import { getDb } from "#db/client.ts";
import { runDatabasePruning } from "#db/prune.ts";
import { tables } from "#db/select/tables.ts";
import { createSession, getAllSessions } from "#db/sessions.ts";
import { settings } from "#db/settings.ts";
import type { SqlStatement } from "#db/sql.ts";
import { acceptInvite, migrateUserToV2Kek } from "#db/user-activation.ts";
import {
  createInvitedUser,
  getUserByUsername,
  hashInviteCode,
  invalidateUsersCache,
  verifyUserPassword,
} from "#db/users.ts";
import { insertInto } from "#db/write.ts";
import { handleRequest } from "#routes";
import { getSessionCookieName } from "#shared/cookies.ts";
import { signCsrfToken } from "#shared/csrf.ts";
import {
  expectAdminLoginSuccess,
  expectFlashRedirect,
} from "#test-utils/assertions/requests.ts";
import { submitJoinForm } from "#test-utils/csrf.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestInvite } from "#test-utils/db-helpers/misc.ts";
import {
  TEST_ADMIN_PASSWORD,
  TEST_ADMIN_USERNAME,
} from "#test-utils/internal.ts";
import {
  ownerDataKey,
  seedV1User,
  sharesOwnerDataKey,
  unwrapUserKey,
} from "#test-utils/kek.ts";
import { mockAdminLoginRequest } from "#test-utils/mocks.ts";
import { mockFormRequest, mockRequest } from "#test-utils/request.ts";

describeWithEnv("KEK v2 (password-bound DATA_KEY)", { db: true }, () => {
  describe("invite self-activation (handoff)", () => {
    it("a routed invite carries a key handoff and no wrapped key yet", async () => {
      await createTestInvite("handoff-pending");
      const invited = (await getUserByUsername("handoff-pending"))!;
      expect(invited.inviteWrappedDataKey).not.toBeNull();
      expect(invited.wrappedDataKey).toBeNull();
      expect(invited.kekVersion).toBe(1);
    });

    it("joining self-activates the user at v2 with the shared DATA_KEY", async () => {
      const { inviteCode } = await createTestInvite("handoff-join");
      await submitJoinForm(inviteCode, {
        password: "joinerpass123",
        passwordConfirm: "joinerpass123",
      });

      const activated = (await getUserByUsername("handoff-join"))!;
      expect(activated.wrappedDataKey).not.toBeNull();
      expect(activated.inviteWrappedDataKey).toBeNull();
      expect(activated.kekVersion).toBe(2);

      const dataKey = await unwrapUserKey(activated, "joinerpass123");
      expect(await sharesOwnerDataKey(dataKey)).toBe(true);
    });

    it("a self-activated user can log in without admin activation", async () => {
      const { inviteCode } = await createTestInvite("handoff-login");
      await submitJoinForm(inviteCode, {
        password: "joinerpass123",
        passwordConfirm: "joinerpass123",
      });

      const response = await handleRequest(
        await mockAdminLoginRequest({
          password: "joinerpass123",
          username: "handoff-login",
        }),
      );
      const cookie = response.headers
        .getSetCookie()
        .find((c) => c.startsWith(`${getSessionCookieName()}=`));
      expect(cookie).toContain(`${getSessionCookieName()}=`);
    });

    it("acceptInvite is single-use: a replay cannot overwrite the account", async () => {
      const { inviteCode } = await createTestInvite("single-use");
      const invited = (await getUserByUsername("single-use"))!;
      const handoff = invited.inviteWrappedDataKey!;

      // First accept consumes the invite and sets the password.
      expect(
        await acceptInvite(invited.id, handoff, inviteCode, "firstpass123"),
      ).toBe(true);
      const wrapAfterFirst = (await getUserByUsername("single-use"))!
        .wrappedDataKey;

      // Replaying with the same (now-stale) handoff must not overwrite.
      expect(
        await acceptInvite(invited.id, handoff, inviteCode, "attacker9999"),
      ).toBe(false);

      const after = (await getUserByUsername("single-use"))!;
      expect(after.wrappedDataKey).toBe(wrapAfterFirst);
      // The first password still works; the replay's password never took.
      expect(await verifyUserPassword(after, "firstpass123")).not.toBeNull();
      expect(await verifyUserPassword(after, "attacker9999")).toBeNull();
    });

    it("the invite is rejected when the owner session has no data key", async () => {
      const owner = (await getUserByUsername(TEST_ADMIN_USERNAME))!;
      await createSession(
        "no-key-token",
        "csrf-nokey",
        Date.now() + 60_000,
        null,
        owner,
      );
      const csrfToken = await signCsrfToken();

      const response = await handleRequest(
        mockFormRequest(
          "/admin/users",
          {
            adminLevel: "manager",
            csrfToken,
            username: "guarded",
          },
          `${getSessionCookieName()}=no-key-token`,
        ),
      );
      expect(response.status).toBe(302);
      assertStringIncludes(
        response.headers.get("location") ?? "",
        "/admin/users/new",
      );
      expect(await getUserByUsername("guarded")).toBeNull();
    });
  });

  describe("legacy invite (no key handoff)", () => {
    it("a pre-handoff invite cannot self-activate and is rejected at /join", async () => {
      await createInvitedUser(
        "legacy-join",
        "manager",
        await hashInviteCode("legacy-join-code"),
        new Date(Date.now() + 600_000).toISOString(),
      );

      // No invite_wrapped_data_key handoff → /join treats it as invalid.
      const response = await handleRequest(
        mockRequest("/join/legacy-join-code"),
      );
      expect(response.status).toBe(404);
      expect(
        (await getUserByUsername("legacy-join"))!.wrappedDataKey,
      ).toBeNull();
    });
  });

  describe("pruneExpiredInvites clears stale handoffs", () => {
    it("deletes expired un-activated invites and keeps valid ones", async () => {
      const dataKey = await ownerDataKey();
      await createInvitedUser(
        "expired-invitee",
        "manager",
        await hashInviteCode("expired-code"),
        new Date(Date.now() - 1000).toISOString(),
        await wrapKeyWithToken(dataKey, "expired-code"),
      );
      await createInvitedUser(
        "valid-invitee",
        "manager",
        await hashInviteCode("valid-code"),
        new Date(Date.now() + 600_000).toISOString(),
        await wrapKeyWithToken(dataKey, "valid-code"),
      );

      await runDatabasePruning();
      // The expired invite (and its DATA_KEY handoff) is gone; the valid one
      // remains so the invitee can still join.
      expect(await getUserByUsername("expired-invitee")).toBeNull();
      expect(await getUserByUsername("valid-invitee")).not.toBeNull();
    });

    it("never deletes a user that has a password set, even with an expired invite", async () => {
      const dataKey = await ownerDataKey();
      // Worst case: no DATA_KEY wrap, but a password IS set, plus an already-
      // expired invite_expiry and a handoff. The password guard must keep it —
      // the prune must never touch an account that has been set up.
      await getDb().execute(
        insertInto(tables.users, {
          adminLevel: await encrypt("manager"),
          inviteExpiry: await encrypt(
            new Date(Date.now() - 1000).toISOString(),
          ),
          inviteWrappedDataKey: await wrapKeyWithToken(dataKey, "pw-set-code"),
          passwordHash: await encrypt("pbkdf2:1000:c2FsdA==:aGFzaA=="),
          usernameHash: await encrypt("has-password"),
          usernameIndex: await hmacHash("has-password"),
        }),
      );
      invalidateUsersCache();

      await runDatabasePruning();
      expect(await getUserByUsername("has-password")).not.toBeNull();
    });
  });

  describe("login migrates a legacy v1 user to v2", () => {
    it("migration won't overwrite a wrap a racing password change wrote", async () => {
      // A stale-cache login can reach the migration after the user's password
      // was already changed (to v2) in another isolate. The guard must leave the
      // new-password wrap intact — overwriting it with one derived from the old
      // password would bind the hash and wrap to different passwords, locking the
      // account out.
      const user = await seedV1User("v1-raced", "oldpass12345");
      const oldHash = (await verifyUserPassword(user, "oldpass12345"))!;

      // The racing password change commits first: row goes to v2, bound to the
      // new password.
      await settings.updateUserPassword(user.id, {
        newPassword: "newpass67890",
        oldKekVersion: user.kekVersion,
        oldPassword: "oldpass12345",
        oldPasswordHash: oldHash,
        oldWrappedDataKey: user.wrappedDataKey!,
      });
      const winningWrap = (await getUserByUsername("v1-raced"))!.wrappedDataKey;

      // Now the stale login's opportunistic migration runs with the old creds.
      await migrateUserToV2Kek(
        user.id,
        await ownerDataKey(),
        "oldpass12345",
        oldHash,
      );

      const final = (await getUserByUsername("v1-raced"))!;
      expect(final.wrappedDataKey).toBe(winningWrap);
      expect(final.kekVersion).toBe(2);
      // The new password still unwraps the shared DATA_KEY.
      expect(
        await sharesOwnerDataKey(await unwrapUserKey(final, "newpass67890")),
      ).toBe(true);
    });
  });

  describe("password change", () => {
    for (const legacy of [false, true]) {
      it(`refuses a v${legacy ? 1 : 2} login if the password changes after verification`, async () => {
        const username = legacy ? "legacy-race" : TEST_ADMIN_USERNAME;
        const user = legacy
          ? await seedV1User(username, TEST_ADMIN_PASSWORD)
          : (await getUserByUsername(username))!;
        const oldPasswordHash = await verifyUserPassword(
          user,
          TEST_ADMIN_PASSWORD,
        );
        const newPassword = "new-login-pass-123";
        const login = async (password: string) =>
          handleRequest(await mockAdminLoginRequest({ password, username }));

        const db = getDb();
        const execute = db.execute.bind(db);
        const response = await (async () => {
          // Let the other request commit just before the upgrade or session insert.
          const write = legacy ? /^UPDATE users / : /^INSERT INTO sessions /;
          using _race = stub(db, "execute", async (statement: SqlStatement) => {
            if (write.test(statement.sql)) {
              expect(
                await settings.updateUserPassword(user.id, {
                  newPassword,
                  oldKekVersion: user.kekVersion,
                  oldPassword: TEST_ADMIN_PASSWORD,
                  oldPasswordHash: oldPasswordHash!,
                  oldWrappedDataKey: user.wrappedDataKey!,
                }),
              ).toBe(true);
            }
            return execute(statement);
          });
          return await login(TEST_ADMIN_PASSWORD);
        })();

        expect(await getAllSessions()).toEqual([]);
        await expectFlashRedirect(
          "/admin",
          "Username or password was wrong",
          false,
        )(response);
        const retry = await login(newPassword);
        await expectAdminLoginSuccess(retry);
      });
    }

    it("changing a legacy v1 user's password re-wraps at v2", async () => {
      const user = await seedV1User("v1-pwchange", "v1pass12345");
      const oldHash = await verifyUserPassword(user, "v1pass12345");

      const ok = await settings.updateUserPassword(user.id, {
        newPassword: "brandnew12345",
        oldKekVersion: user.kekVersion,
        oldPassword: "v1pass12345",
        oldPasswordHash: oldHash!,
        oldWrappedDataKey: user.wrappedDataKey!,
      });
      expect(ok).toBe(true);

      const updated = (await getUserByUsername("v1-pwchange"))!;
      expect(updated.kekVersion).toBe(2);
      const dataKey = await unwrapUserKey(updated, "brandnew12345");
      expect(await sharesOwnerDataKey(dataKey)).toBe(true);
    });
  });

  describe("security property", () => {
    it("a v2 wrap cannot be unwrapped with the DB-recoverable v1 KEK", async () => {
      const owner = (await getUserByUsername(TEST_ADMIN_USERNAME))!;
      const hash = (await verifyUserPassword(owner, TEST_ADMIN_PASSWORD))!;

      // The v1 KEK from the stored (DB-recoverable) hash must NOT unwrap the v2
      // wrap — only the raw password's KEK does.
      await expect(
        unwrapKey(owner.wrappedDataKey!, await deriveKEK(hash)),
      ).rejects.toThrow();

      const dataKey = await unwrapKey(
        owner.wrappedDataKey!,
        await deriveKEKFromPassword(TEST_ADMIN_PASSWORD, hash),
      );
      expect(dataKey.type).toBe("secret");
    });
  });
});
