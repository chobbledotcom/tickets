/**
 * Working out who is calling, once per request.
 *
 * The answer is kept for the rest of the request, so a route that asks again
 * after the router already asked does not go back to the database. A request
 * that turns out to be nobody is remembered too.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { execute } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import {
  getAuthenticatedApiKey,
  getAuthenticatedSession,
} from "#routes/auth-session.ts";
import { getSessionCookieName } from "#shared/cookies.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { setupErrorSpy } from "#test-utils/error-spy.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import { createSessionWithoutKey } from "#test-utils/role-sessions.ts";
import {
  createTestApiKeyToken,
  getTestSession,
  requestAsApiKey,
} from "#test-utils/session.ts";

const requestWith = (cookie?: string): Request =>
  new Request("http://localhost/admin/", {
    headers: cookie ? { cookie, host: "localhost" } : { host: "localhost" },
  });

const cookieFor = (token: string) => `${getSessionCookieName()}=${token}`;

describeWithEnv("who is calling, kept for the request", { db: true }, () => {
  it("answers the same session after the row it came from is gone", async () => {
    const { cookie } = await getTestSession();

    await withRequestContext(async () => {
      const first = await getAuthenticatedSession(requestWith(cookie));
      expect(first?.adminLevel).toBe("owner");

      await execute(sql`DELETE FROM sessions`);

      expect(await getAuthenticatedSession(requestWith(cookie))).toEqual(first);
    });
  });

  it("answers nobody again after a session appears mid-request", async () => {
    // The first ask settles the question. A row created afterwards belongs to
    // the next request, not this one.
    const token = "a-token-nothing-knows-yet";

    await withRequestContext(async () => {
      expect(await getAuthenticatedSession(requestWith(cookieFor(token)))).toBe(
        null,
      );

      await createSessionWithoutKey(token, "csrf", Date.now() + 60_000);

      expect(await getAuthenticatedSession(requestWith(cookieFor(token)))).toBe(
        null,
      );
    });
  });

  it("reuses only the bearer token that passed the gate", async () => {
    const apiKey = await createTestApiKeyToken();
    const request = requestAsApiKey("/api/admin/x", apiKey);

    await withRequestContext(async () => {
      const byKey = await getAuthenticatedApiKey(request);
      expect(byKey).toMatchObject({ adminLevel: "owner" });

      await execute(sql`DELETE FROM api_keys`);
      expect(await getAuthenticatedApiKey(request)).toEqual(byKey);
      const other = requestAsApiKey("/api/admin/x", "different-key");
      expect(await getAuthenticatedApiKey(other)).toBeNull();
      expect(await getAuthenticatedSession(request)).toBeNull();
    });
  });

  it("does not accept a cached cookie token as a bearer key", async () => {
    const { cookie } = await getTestSession();
    await withRequestContext(async () => {
      const session = await getAuthenticatedSession(requestWith(cookie));
      expect(session?.adminLevel).toBe("owner");
      const asBearer = requestAsApiKey("/api/admin/x", session!.token);
      expect(await getAuthenticatedApiKey(asBearer)).toBeNull();
    });
  });
});

describeWithEnv("a session that cannot be honoured", { db: true }, () => {
  const errors = setupErrorSpy();

  it("is refused when it has run out", async () => {
    const token = "expired-token";
    await createSessionWithoutKey(token, "csrf", Date.now() - 1000);

    await withRequestContext(async () => {
      expect(await getAuthenticatedSession(requestWith(cookieFor(token)))).toBe(
        null,
      );
    });
  });

  it("is refused, and reported, when its user is gone", async () => {
    const token = "orphan-token";
    await createSessionWithoutKey(token, "csrf", Date.now() + 60_000);
    await execute(sql`DELETE FROM users WHERE id = 1`);

    await withRequestContext(async () => {
      expect(await getAuthenticatedSession(requestWith(cookieFor(token)))).toBe(
        null,
      );
    });

    expect(
      errors.contains("Session references non-existent user, invalidating"),
    ).toBe(true);
  });

  it("is refused when the request carries no cookie at all", async () => {
    await withRequestContext(async () => {
      expect(await getAuthenticatedSession(requestWith())).toBe(null);
    });
  });
});
