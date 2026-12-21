/**
 * Authenticating with an API key instead of a session cookie.
 *
 * The key travels as a Bearer token. A wrong key is counted against the
 * caller's address, so guessing runs out of tries, and every refusal is logged
 * with the reason it was refused.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { execute } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import { getAuthenticatedApiKey } from "#routes/auth-session.ts";
import { MAX_APIKEY_ATTEMPTS } from "#shared/limits.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { setupErrorSpy } from "#test-utils/error-spy.ts";
import { createTestApiKeyToken } from "#test-utils/session.ts";

/** A request carrying whatever the caller wants in the Authorization header. */
const withAuthorization = (value: string): Request =>
  new Request("http://localhost/api/admin/x", {
    headers: { authorization: value, host: "localhost" },
  });

describeWithEnv("reading the Bearer token", { db: true }, () => {
  it("accepts a key sent the way the API documents it", async () => {
    const apiKey = await createTestApiKeyToken();

    const session = await getAuthenticatedApiKey(
      withAuthorization(`Bearer ${apiKey}`),
    );

    expect(session).toMatchObject({ adminLevel: "owner" });
  });

  it("ignores a key sent without the Bearer word", async () => {
    const apiKey = await createTestApiKeyToken();

    expect(await getAuthenticatedApiKey(withAuthorization(apiKey))).toBe(null);
  });

  it("ignores an authorization header of another scheme", async () => {
    const apiKey = await createTestApiKeyToken();

    expect(
      await getAuthenticatedApiKey(withAuthorization(`Basic ${apiKey}`)),
    ).toBe(null);
  });

  it("ignores a scheme that only looks like Bearer", async () => {
    // "Bearer!" is the same length as "Bearer ", so a check that counted
    // characters instead of matching the word would let this through.
    const apiKey = await createTestApiKeyToken();

    expect(
      await getAuthenticatedApiKey(withAuthorization(`Bearer!${apiKey}`)),
    ).toBe(null);
  });

  it("ignores a request with no authorization header at all", async () => {
    expect(
      await getAuthenticatedApiKey(new Request("http://localhost/api/admin/x")),
    ).toBe(null);
  });
});

describeWithEnv("refusing a Bearer token", { db: true }, () => {
  const errors = setupErrorSpy();

  /** Create a real key, break it with `damage`, then require the request to be
   *  refused and the log to name `reason`. */
  const expectRefusedKey = async (
    reason: string,
    damage?: () => Promise<unknown>,
  ): Promise<void> => {
    const apiKey = await createTestApiKeyToken();
    await damage?.();

    expect(
      await getAuthenticatedApiKey(withAuthorization(`Bearer ${apiKey}`)),
    ).toBe(null);
    expect(errors.contains(reason)).toBe(true);
  };

  it("says the token matched no key", async () => {
    expect(
      await getAuthenticatedApiKey(withAuthorization("Bearer nonsense")),
    ).toBe(null);
    expect(errors.contains("Bearer token does not match any API key")).toBe(
      true,
    );
  });

  it("counts each wrong token and locks the caller out", async () => {
    for (let attempt = 0; attempt < MAX_APIKEY_ATTEMPTS; attempt++) {
      await getAuthenticatedApiKey(
        withAuthorization(`Bearer wrong-${attempt}`),
      );
    }

    // The lockout is by address, so even the real key is refused while it
    // holds — that is what makes the counting observable.
    const token = await createTestApiKeyToken();
    expect(
      await getAuthenticatedApiKey(withAuthorization(`Bearer ${token}`)),
    ).toBe("rate-limited");
    expect(errors.contains("API key authentication rate limited")).toBe(true);
  });

  it("says the key's stored data key could not be opened", async () => {
    await expectRefusedKey("API key wrapped data key corrupted", () =>
      execute(
        sql`UPDATE api_keys SET wrapped_data_key = ${"not-a-wrapped-key"} WHERE user_id = 1`,
      ),
    );
  });

  it("says the key points at a user who is gone", async () => {
    await expectRefusedKey("API key references non-existent user", () =>
      execute(sql`UPDATE api_keys SET user_id = 9999 WHERE user_id = 1`),
    );
  });
});
