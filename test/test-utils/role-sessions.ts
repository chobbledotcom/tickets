/**
 * Shared user-row and session setup for restricted roles: keyed roles that
 * carry the shared data key (manager, agent, scanner) and keyless roles
 * (editor).
 */

import type { WrappedKey } from "#crypto/sealed.ts";
import { tables } from "#db/select/tables.ts";
import { createSession } from "#db/sessions.ts";
import {
  getUserById,
  getUserByUsername,
  invalidateUsersCache,
} from "#db/users.ts";
import { insertInto, type NewValues } from "#db/write.ts";
import { getSessionCookieName } from "#shared/cookies.ts";
import type { AdminLevel } from "#types";

/** A session without a data key for an existing account. */
export const createSessionWithoutKey = async (
  token: string,
  csrfToken: string,
  expires: number,
  userId = 1,
): Promise<void> => {
  const user = await getUserById(userId);
  await createSession(token, csrfToken, expires, null, user!);
};

/** Insert a user row and open a live session for it. */
const createUserWithSession = async (
  username: string,
  row: NewValues<"users">,
  session: {
    token: string;
    csrfToken: string;
    wrappedKey: WrappedKey | null;
  },
): Promise<number> => {
  const { getDb } = await import("#db/client.ts");
  await getDb().execute(insertInto(tables.users, row));
  invalidateUsersCache();
  const user = (await getUserByUsername(username))!;
  await createSession(
    session.token,
    session.csrfToken,
    Date.now() + 60_000,
    session.wrappedKey,
    user,
  );
  return user.id;
};

/** Options for creating a restricted-role user and live session. */
export interface RoleSessionSpec {
  csrfToken: string;
  keyed: boolean;
  password?: string | undefined;
  role: AdminLevel;
  token: string;
  username: string;
}

/**
 * Create a restricted-role user and open a live session for it.
 *
 * Production stores and indexes usernames lower-cased, so this normalises
 * `spec.username` the same way. When `keyed` is true, both the user row and
 * the session wrap the shared owner data key (derived from `password` when
 * given so the real login flow exercises v1→v2 migration, otherwise a
 * placeholder wrapping). Keyless roles (editors) hold `kekVersion: 2` and
 * null wrapped keys.
 */
export const createRoleSession = async (
  spec: RoleSessionSpec,
): Promise<{ cookie: string; userId: number }> => {
  const { encrypt: enc } = await import("#crypto/encryption.ts");
  const { hashPassword, hmacHash } = await import("#crypto/hashing.ts");
  const username = spec.username.toLowerCase();
  const passwordHash = spec.password ? await hashPassword(spec.password) : "";
  const passwordHashEnc = passwordHash ? await enc(passwordHash) : "";

  const keys = spec.keyed
    ? await (async () => {
        const { deriveKEK, wrapKey, wrapKeyWithToken } = await import(
          "#crypto/keys.ts"
        );
        const { getOwnerDataKey } = await import("#test-utils/owner-key.ts");
        const dataKey = await getOwnerDataKey();
        return {
          sessionKey: await wrapKeyWithToken(dataKey, spec.token),
          userRow: {
            wrappedDataKey: passwordHash
              ? await wrapKey(dataKey, await deriveKEK(passwordHash))
              : await wrapKeyWithToken(dataKey, "user-key-placeholder"),
          },
        };
      })()
    : {
        sessionKey: null,
        userRow: { kekVersion: 2 as const, wrappedDataKey: null },
      };

  const userId = await createUserWithSession(
    username,
    {
      adminLevel: await enc(spec.role),
      passwordHash: passwordHashEnc,
      usernameHash: await enc(username),
      usernameIndex: await hmacHash(username),
      ...keys.userRow,
    },
    {
      csrfToken: spec.csrfToken,
      token: spec.token,
      wrappedKey: keys.sessionKey,
    },
  );
  return { cookie: `${getSessionCookieName()}=${spec.token}`, userId };
};

/** Create a keyed role user with no password set and a live session for it. */
export const createKeyedRoleSession = (
  role: AdminLevel,
  named: { csrfToken: string; token: string; username: string },
): Promise<{ cookie: string; userId: number }> =>
  createRoleSession({ ...named, keyed: true, role });

/**
 * Create a scanner-class user that shares the test data key, plus a live
 * session for it.
 */
export const createTestScannerSession = (
  opts: { token?: string; username?: string } = {},
): Promise<{ cookie: string; userId: number }> =>
  createKeyedRoleSession("scanner", {
    csrfToken: "scanner-csrf",
    token: opts.token ?? "scanner-session",
    username: opts.username ?? "testscanner",
  });
