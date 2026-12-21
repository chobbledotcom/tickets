import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { hashPassword } from "#crypto/hashing.ts";
import type { WrappedKey } from "#crypto/sealed.ts";
import { generateSecureToken } from "#crypto/utils.ts";
import { createSession } from "#db/sessions.ts";
import { settings } from "#db/settings.ts";
import {
  createUser,
  getUserByUsername,
  verifyUserPassword,
} from "#db/users.ts";
import { lazyRef } from "#fp";
import { handleRequest } from "#routes";
import { buildSessionCookie } from "#shared/cookies.ts";
import { signCsrfToken } from "#shared/csrf.ts";
import { hostEmail } from "#shared/email.ts";
import { getAllActivityLog } from "#test-utils/activity-log.ts";
import { expectFormError } from "#test-utils/assertions/redirect.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { validEmail } from "#test-utils/email.ts";
import { type EnvScope, withEnv } from "#test-utils/env.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";
import { TEST_ADMIN_USERNAME } from "#test-utils/internal.ts";
import { withMocks } from "#test-utils/mocks.ts";
import { mockFormRequest } from "#test-utils/request.ts";
import { adminFormPost } from "#test-utils/session.ts";

const SUPERUSER_ROUTE = "/admin/settings/superuser";

/** POST a superuserChoice to the route (omit the argument for a missing field). */
const postChoice = (superuserChoice?: string) =>
  adminFormPost(
    SUPERUSER_ROUTE,
    superuserChoice === undefined ? {} : { superuserChoice },
  );

/** Run `body` with the credentials email succeeding (fetch → 200). */
const withEmailOk = async (body: () => Promise<void>): Promise<void> => {
  using _fetch = stubFetch(new Response());
  await body();
};

/** restoreAdminEmail + POST self-managed; returns the handler response. */
const postSelfManaged = (): ReturnType<typeof postChoice> => {
  restoreAdminEmail("admin@example.com");
  return postChoice("self-managed");
};

/** Check the refusal when the host cannot offer recovery. */
const expectNotAvailable = async (
  choice: string,
  email: string | undefined,
): Promise<void> => {
  restoreAdminEmail(email);
  const { response } = await postChoice(choice);
  await expectFormError(response, "Superuser is not available", 503);
};

/** setupForEnable + POST enable-superuser with email OK; runs `body(response)`. */
const withEnableSuperuser = (
  body: (response: Response) => unknown,
): Promise<void> => {
  setupForEnable("admin@example.com");
  return withEmailOk(async () => {
    const { response } = await postChoice("enable-superuser");
    await body(response);
  });
};

/** Run `body` with the credentials email succeeding; `body` receives the
 *  `{ value }` ref into which the emailed password is recorded. */
const withCapturedPassword = async (
  body: (captured: { value: string }) => Promise<void>,
): Promise<void> => {
  const captured = { value: "" };
  using _fetch = stubFetch((_url, init) => {
    const reqBody = JSON.parse((init?.body as string) ?? "{}") as Record<
      string,
      unknown
    >;
    const match = String(reqBody.text ?? "").match(/Password: (.+)/);
    if (match) captured.value = match[1]!;
    return new Response();
  });
  await body(captured);
};

// ---------------------------------------------------------------------------
// Route setup and auth guards
// ---------------------------------------------------------------------------

describeWithEnv("server (admin settings superuser)", { db: true }, () => {
  afterEach(() => {
    clearAdminEmailEnv();
    hostEmail.setOverride(null);
  });

  // ---------------------------------------------------------------------------
  // POST "self-managed" — success
  // ---------------------------------------------------------------------------

  describe("POST self-managed — success", () => {
    it("persists superuserChoice to 'self-managed'", async () => {
      const { response } = await postSelfManaged();
      expect(response.status).toBe(303);
      expect(settings.superuserChoice).toBe("self-managed");
    });

    it("logs activity 'Superuser recovery declined'", async () => {
      const { response } = await postSelfManaged();
      expect(response.status).toBe(303);
      const logs = await getAllActivityLog();
      expect(
        logs.some((l) => l.message === "Superuser recovery declined"),
      ).toBe(true);
    });

    it("redirects to /admin/settings with success flash", async () => {
      const { response } = await postSelfManaged();
      await expectFlashRedirect(
        "/admin/settings/account?form=settings-superuser#settings-superuser",
        "Superuser recovery declined",
      )(response);
    });

    it("is idempotent (already self-managed)", async () => {
      await postSelfManaged();
      const { response } = await postSelfManaged();
      expect(response.status).toBe(303);
      expect(settings.superuserChoice).toBe("self-managed");
    });
  });

  // ---------------------------------------------------------------------------
  // POST "self-managed" — errors
  // ---------------------------------------------------------------------------

  describe("POST self-managed — errors", () => {
    it("shows an error when ADMIN_EMAIL_ADDRESS is unset", () =>
      expectNotAvailable("self-managed", undefined));

    it("shows an error when ADMIN_EMAIL_ADDRESS is invalid", () =>
      expectNotAvailable("self-managed", "not-an-email"));

    it("reports a conflict when the derived username already exists", async () => {
      restoreAdminEmail("admin@example.com");
      await createUser("admin", "", null, "owner");
      const { response } = await postChoice("self-managed");
      expect(settings.superuserChoice).toBe("");
      await expectFormError(response, "already exists", 409);
    });
  });

  // ---------------------------------------------------------------------------
  // POST "enable-superuser" — full success path
  // ---------------------------------------------------------------------------

  describe("POST enable-superuser — success path", () => {
    it("creates a user with the derived username", () =>
      withEnableSuperuser(async (response) => {
        expect(response.status).toBe(303);
        const user = await getUserByUsername("admin");
        expect(user).not.toBeNull();
      }));

    it("created user has a hashed password (not stored in plaintext)", () =>
      withEnableSuperuser(async () => {
        const user = await getUserByUsername("admin");
        expect(user!.passwordHash).not.toBe("");
        assert(!user!.passwordHash.includes("pass1234"));
      }));

    it("created user has wrapped_data_key set", () =>
      withEnableSuperuser(async () => {
        const user = await getUserByUsername("admin");
        expect(user!.wrappedDataKey).not.toBeNull();
      }));

    it("created user's admin level decrypts to 'owner'", () =>
      withEnableSuperuser(async () => {
        const user = await getUserByUsername("admin");
        const { decryptAdminLevel } = await import("#db/users.ts");
        const level = await decryptAdminLevel(user!);
        expect(level).toBe("owner");
      }));

    it("settings.superuserChoice persisted as 'enabled' after email success", () =>
      withEnableSuperuser((response) => {
        expect(response.status).toBe(303);
        expect(settings.superuserChoice).toBe("enabled");
      }));

    it("logActivity called with \"Superuser 'admin' enabled\"", () =>
      withEnableSuperuser(async () => {
        const logs = await getAllActivityLog();
        expect(
          logs.some((l) => l.message === "Superuser 'admin' enabled"),
        ).toBe(true);
      }));

    it("redirects to /admin/settings on success", () =>
      withEnableSuperuser((response) =>
        expectFlashRedirect(
          "/admin/settings/account?form=settings-superuser#settings-superuser",
          "Superuser enabled and credentials sent",
        )(response),
      ));

    it("generated password is 12 characters", async () => {
      await setupForEnable("admin@example.com");
      await withCapturedPassword(async (captured) => {
        await postChoice("enable-superuser");
        expect(captured.value.length).toBe(12);
      });
    });

    it("verifyUserPassword succeeds with the generated password", async () => {
      await setupForEnable("admin@example.com");
      await withCapturedPassword(async (captured) => {
        await postChoice("enable-superuser");
        const user = await getUserByUsername("admin");
        expect(user).not.toBeNull();
        const ok = await verifyUserPassword(user!, captured.value);
        expect(ok).toMatch(/^pbkdf2:/);
      });
    });
  });

  // ---------------------------------------------------------------------------
  // POST "enable-superuser" — email config fallback
  // ---------------------------------------------------------------------------

  describe("POST enable-superuser — email config fallback", () => {
    it("falls back to host email config when DB email config is null", async () => {
      restoreAdminEmail("admin@example.com");
      hostEmail.setOverride({
        apiKey: "host-key",
        fromAddress: validEmail("host@example.com"),
        provider: "resend",
      });
      await withEmailOk(async () => {
        const { response } = await postChoice("enable-superuser");
        expect(response.status).toBe(303);
        expect(settings.superuserChoice).toBe("enabled");
      });
    });
  });

  // ---------------------------------------------------------------------------
  // POST "enable-superuser" — error: missing env / existing user / validation
  // ---------------------------------------------------------------------------

  describe("POST enable-superuser — error: missing env", () => {
    it("shows an error when ADMIN_EMAIL_ADDRESS is unset", () =>
      expectNotAvailable("enable-superuser", undefined));

    it("shows an error when ADMIN_EMAIL_ADDRESS is invalid", () =>
      expectNotAvailable("enable-superuser", "not-an-email"));
  });

  describe("POST enable-superuser — error: existing user", () => {
    it("reports a conflict for an active superuser", async () => {
      restoreAdminEmail("admin@example.com");
      const passwordHash = await hashPassword("test");
      // Hand-crafted stored wrap — test fixture cast.
      await createUser(
        "admin",
        passwordHash,
        "wrapped-bytes" as WrappedKey,
        "owner",
      );
      const { response } = await postChoice("enable-superuser");
      await expectFormError(response, "already activated", 409);
    });

    it("reports the existing username for an inactive superuser", async () => {
      restoreAdminEmail("admin@example.com");
      await createUser("admin", "", null, "owner");
      const { response } = await postChoice("enable-superuser");
      await expectFormError(response, "Username admin", 409);
    });
  });

  // ---------------------------------------------------------------------------
  // POST "enable-superuser" — error: missing email config
  // ---------------------------------------------------------------------------

  describe("POST enable-superuser — error: missing email config", () => {
    it("shows an error when neither DB nor host email config is set", async () => {
      restoreAdminEmail("admin@example.com");
      hostEmail.setOverride(null);
      const { response } = await postChoice("enable-superuser");
      await expectFormError(response, "Email must be configured", 503);
    });

    it("email config error is returned before any user is created", async () => {
      restoreAdminEmail("admin@example.com");
      hostEmail.setOverride(null);
      await postChoice("enable-superuser");
      const user = await getUserByUsername("admin");
      expect(user).toBeNull();
    });
  });

  // ---------------------------------------------------------------------------
  // POST "enable-superuser" — error: email sending fails
  // ---------------------------------------------------------------------------

  describe("POST enable-superuser — error: email sending fails", () => {
    const EMAIL_FAILURES = [
      {
        name: "when email returns non-2xx status, the newly created user is deleted",
        reply: new Response("Error", { status: 500 }),
      },
      {
        name: "when email.send throws an exception, the user is deleted",
        reply: new Error("NetworkError"),
      },
      {
        name: "when email returns status 400, user is still deleted",
        reply: new Response("Bad Request", { status: 400 }),
      },
    ];

    for (const { name, reply } of EMAIL_FAILURES) {
      it(name, async () => {
        await setupForEnable("admin@example.com");
        using _fetch = stubFetch(reply);
        const { response } = await postChoice("enable-superuser");
        await expectFormError(
          response,
          "Failed to send superuser credentials email",
          502,
        );
        const user = await getUserByUsername("admin");
        expect(user).toBeNull();
      });
    }

    const DELETE_FAILURES: { name: string; rejection: unknown }[] = [
      {
        name: "when email fails and deleteUser throws an Error, still reports the email failure",
        rejection: new Error("DB delete failed"),
      },
      {
        name: "when email fails and deleteUser throws a non-Error, still reports the email failure",
        rejection: "non-error rejection",
      },
    ];

    for (const { name, rejection } of DELETE_FAILURES) {
      it(name, async () => {
        await setupForEnable("admin@example.com");
        const { getDb: getDbFn } = await import("#db/client.ts");
        const db = getDbFn();
        const batch = db.batch.bind(db);
        await withMocks(
          () => ({
            batchStub: stub(db, "batch", (statements, mode) =>
              statements.some((statement) =>
                statement.sql.startsWith("DELETE FROM users"),
              )
                ? Promise.reject(rejection)
                : batch(statements, mode),
            ),
            fetchStub: stubFetch(new Response("Error", { status: 500 })),
          }),
          async () => {
            const { response } = await postChoice("enable-superuser");
            await expectFormError(
              response,
              "Failed to send superuser credentials email",
              502,
            );
          },
        );
      });
    }
  });

  it("POST enable-superuser returns error when session lacks wrappedDataKey", async () => {
    restoreAdminEmail("admin@example.com");
    hostEmail.setOverride({
      apiKey: "k",
      fromAddress: validEmail("f@e.com"),
      provider: "resend",
    });
    const user = await getUserByUsername(TEST_ADMIN_USERNAME);
    expect(user).not.toBeNull();
    const token = generateSecureToken();
    const csrf = await signCsrfToken(token);
    await createSession(token, csrf, Date.now() + 60_000, null, user!.id);
    const cookie = buildSessionCookie(token);
    const response = await handleRequest(
      mockFormRequest(
        SUPERUSER_ROUTE,
        { csrfToken: csrf, superuserChoice: "enable-superuser" },
        cookie,
      ),
    );
    await expectFormError(response, "session lacks data key", 403);
  });

  // ---------------------------------------------------------------------------
  // POST validation variants
  // ---------------------------------------------------------------------------

  describe("POST validation variants", () => {
    for (const choice of [undefined, "", "enable", "Self-Managed"]) {
      const label = choice === undefined ? "missing" : `"${choice}"`;
      it(`creates no recovery account and sends no email for ${label}`, async () => {
        setupForEnable("admin@example.com");
        using mail = stubFetch(new Response());
        const { response } = await postChoice(choice);
        await expectFormError(response, "Invalid choice");
        expect(mail.calls).toEqual([]);
        expect(await getUserByUsername("admin")).toBeNull();
        expect(settings.superuserChoice).toBe("");
      });
    }
  });
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const [getAdminEmailEnv, setAdminEmailEnv] = lazyRef<EnvScope | null>(
  () => null,
);

const clearAdminEmailEnv = (): void => {
  getAdminEmailEnv()?.dispose();
  setAdminEmailEnv(null);
};

function restoreAdminEmail(value: string | undefined): void {
  clearAdminEmailEnv();
  setAdminEmailEnv(withEnv({ ADMIN_EMAIL_ADDRESS: value }));
}

function setupForEnable(email: string): void {
  restoreAdminEmail(email);
  hostEmail.setOverride({
    apiKey: "k",
    fromAddress: validEmail("f@e.com"),
    provider: "resend",
  });
}
