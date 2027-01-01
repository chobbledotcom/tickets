import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { decryptWithOwnerKey, encryptWithOwnerKey } from "#crypto/hybrid.ts";

import type { WrappedKey } from "#crypto/sealed.ts";
import { getDb } from "#db/client.ts";
import { settings } from "#db/settings.ts";
import { sql } from "#db/sql.ts";
import { setCachedSession } from "#shared/session/context.ts";
import {
  getRequestPrivateKey,
  requireRequestPrivateKey,
  SessionKeyError,
} from "#shared/session/private-key.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import { getTestAuthSession, withTestSession } from "#test-utils/session.ts";

const withCachedSession = (
  session: Parameters<typeof setCachedSession>[0],
  fn: () => Promise<CryptoKey | null>,
): Promise<CryptoKey | null> =>
  withRequestContext(() => {
    setCachedSession(session);
    return fn();
  });

describeWithEnv("shared > session private key", { db: true }, () => {
  it("returns null when the session has no wrapped data key", async () => {
    expect(
      await withCachedSession(
        {
          adminLevel: "editor",
          token: "token",
          userId: 1,
          wrappedDataKey: null,
        },
        getRequestPrivateKey,
      ),
    ).toBeNull();
  });

  it("returns null when the stored private key is missing", async () => {
    await getDb().execute(
      sql`DELETE FROM settings WHERE key = 'wrapped_private_key'`,
    );
    settings.invalidateCache();
    expect(
      await withCachedSession(
        {
          adminLevel: "owner",
          token: "token",
          userId: 1,
          wrappedDataKey: "wrapped" as WrappedKey,
        },
        getRequestPrivateKey,
      ),
    ).toBeNull();
  });

  it("returns null when the session key cannot be unwrapped", async () => {
    expect(
      await withCachedSession(
        {
          adminLevel: "owner",
          token: "token",
          userId: 1,
          wrappedDataKey: "corrupt-key-data" as WrappedKey,
        },
        getRequestPrivateKey,
      ),
    ).toBeNull();
  });

  it("getRequestPrivateKey returns null outside a request and inside a request with no session", async () => {
    expect(await getRequestPrivateKey()).toBeNull();
    expect(await withRequestContext(getRequestPrivateKey)).toBeNull();
  });

  it("requireRequestPrivateKey throws SessionKeyError with no session in scope", async () => {
    await expect(requireRequestPrivateKey()).rejects.toBeInstanceOf(
      SessionKeyError,
    );
  });

  it("SessionKeyError reports its own name, not the generic Error", () => {
    expect(new SessionKeyError().name).toBe("SessionKeyError");
  });

  it("resolves the current request's key, which decrypts owner-key data", async () => {
    const sealed = await encryptWithOwnerKey("top secret", settings.publicKey);

    const opened = await withTestSession(async () => {
      const key = await requireRequestPrivateKey();
      return decryptWithOwnerKey(sealed, key);
    });

    expect(opened).toBe("top secret");
  });

  it("memoises the derivation promise within a request for the same session token", async () => {
    const result = await withTestSession(async () => {
      const first = getRequestPrivateKey();
      const second = getRequestPrivateKey();
      const [firstKey, secondKey] = await Promise.all([first, second]);
      return {
        firstKey,
        sameKey: firstKey === secondKey,
        samePromise: first === second,
      };
    });

    expect(result.samePromise).toBe(true);
    expect(result.sameKey).toBe(true);
    expect(result.firstKey).not.toBeNull();
  });

  it("re-derives when the cached session token changes inside a request", async () => {
    const session = await getTestAuthSession();
    const outcome = await withRequestContext(async () => {
      setCachedSession(session);
      const firstKey = await getRequestPrivateKey();
      setCachedSession({ ...session, token: `${session.token}-other` });
      const secondPromise = getRequestPrivateKey();
      const secondKey = await secondPromise;
      return { firstKey, secondKey };
    });

    expect(outcome.firstKey).not.toBeNull();
    expect(outcome.secondKey).toBeNull();
  });

  it("fails closed after setCachedSession(null) even when a key was memoised", async () => {
    const session = await getTestAuthSession();
    await withRequestContext(async () => {
      setCachedSession(session);
      expect(await getRequestPrivateKey()).not.toBeNull();
      setCachedSession(null);
      expect(await getRequestPrivateKey()).toBeNull();
      await expect(requireRequestPrivateKey()).rejects.toBeInstanceOf(
        SessionKeyError,
      );
    });
  });

  it("isolates concurrent requests with different sessions", async () => {
    const session = await getTestAuthSession();
    const [validKey, invalidKey] = await Promise.all([
      withCachedSession(session, getRequestPrivateKey),
      withCachedSession(
        {
          adminLevel: "owner",
          token: "other-token",
          userId: 2,
          wrappedDataKey: "corrupt-key-data" as WrappedKey,
        },
        getRequestPrivateKey,
      ),
    ]);

    expect(validKey).not.toBeNull();
    expect(invalidKey).toBeNull();
  });

  it("the key is scoped to the request: unavailable once the context exits", async () => {
    await withTestSession(async () => {
      expect(await getRequestPrivateKey()).not.toBeNull();
    });
    // Outside the request context the accessor fails closed — no key lingers
    // in scope to leak into an unrelated caller.
    expect(await getRequestPrivateKey()).toBeNull();
  });
});
