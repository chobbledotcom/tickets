import { generateSecureToken } from "#crypto/utils.ts";
import { createApiKey } from "#db/api-keys.ts";
import { tables } from "#db/select/tables.ts";
import { getSession } from "#db/sessions.ts";
import { insertInto } from "#db/write.ts";
import { handleRequest } from "#routes";
import type { AuthSession } from "#routes/auth.ts";
import { getSessionCookieName } from "#shared/cookies.ts";
import { signCsrfToken } from "#shared/csrf.ts";
import { requireValue } from "#shared/required-value.ts";
import { setCachedSession } from "#shared/session-context.ts";
import { awaitTestRequest, testPageHtml } from "#test-utils/app-request.ts";
import { extractCsrfToken } from "#test-utils/csrf.ts";
import type { TestListingOverrides } from "#test-utils/factories.ts";
import type { TestFormValues } from "#test-utils/form-values.ts";
import {
  getInternalTestSession,
  setTestSession,
  TEST_ADMIN_PASSWORD,
  TEST_ADMIN_USERNAME,
} from "#test-utils/internal.ts";
import { mockAdminLoginRequest } from "#test-utils/mocks.ts";
import { mockMultipartRequest } from "#test-utils/request.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import {
  createKeyedRoleSession,
  createUserWithSession,
} from "#test-utils/role-sessions.ts";
import { getSetupState } from "#test-utils/test-state.ts";
import type { Listing } from "#types";

export const loginAsAdmin = async (
  username: string = TEST_ADMIN_USERNAME,
  password: string = TEST_ADMIN_PASSWORD,
): Promise<{
  cookie: string;
  csrfToken: string;
}> => {
  const loginCsrfToken = requireValue(
    extractCsrfToken(await testPageHtml("/admin/")),
    "Failed to get CSRF token for admin login",
  );

  const loginResponse = await handleRequest(
    await mockAdminLoginRequest({ password, username }, loginCsrfToken),
  );
  const cookie = requireValue(
    loginResponse.headers
      .getSetCookie()
      .find((c) => c.startsWith(`${getSessionCookieName()}=`)),
    "No session cookie in login response",
  );
  const csrfToken = await signCsrfToken();

  return { cookie, csrfToken };
};

export const getTestSession = async (): Promise<{
  cookie: string;
  csrfToken: string;
}> => {
  const current = getInternalTestSession();
  if (current) return current;

  const cached = getSetupState()?.session;
  if (cached) {
    const { getDb } = await import("#db/client.ts");
    await getDb().execute(insertInto(tables.sessions, cached.sessionRow));
    const csrfToken = await signCsrfToken();
    const session = { cookie: cached.cookie, csrfToken };
    setTestSession(session);
    return session;
  }

  const session = await loginAsAdmin();
  setTestSession(session);
  return session;
};

export const testCookie = async (): Promise<string> =>
  (await getTestSession()).cookie;

export const testCsrfToken = async (): Promise<string> =>
  (await getTestSession()).csrfToken;

/** Build an owner AuthSession from the live test admin session row. */
export const getTestAuthSession = async (): Promise<AuthSession> => {
  const cookie = await testCookie();
  const token = cookie.match(
    new RegExp(`${getSessionCookieName()}=([^;]+)`),
  )![1]!;
  const session = requireValue(
    await getSession(token),
    "Test admin session row not found",
  );
  return {
    adminLevel: "owner",
    token,
    userId: session.userId!,
    wrappedDataKey: session.wrappedDataKey,
  };
};

/**
 * Run `fn` inside a request-scoped session context for the test admin owner,
 * mirroring the server's per-request `runWithSessionContext` wrapper. Use this
 * around direct calls to code that reads the private key from the current
 * request (e.g. activity-log decryption via `requireRequestPrivateKey`), which
 * otherwise has no session in scope in a unit test and fails closed.
 */
export const withTestSession = async <T>(fn: () => Promise<T>): Promise<T> => {
  const session = await getTestAuthSession();
  return withRequestContext(async () => {
    setCachedSession(session);
    return fn();
  });
};

/**
 * Re-establish the cached test admin session after an action that logged the
 * owner out (e.g. a password change deletes existing sessions). Logs in fresh
 * with the given password and replaces the cached session, so subsequent
 * `withTestSession` / `getTestSession` calls resolve a valid session.
 */
export const reloginAsAdmin = async (
  password: string,
  username: string = TEST_ADMIN_USERNAME,
): Promise<void> => {
  setTestSession(await loginAsAdmin(username, password));
};

export const createTestManagerSession = async (
  token = "mgr-session",
  rawUsername = "testmanager",
): Promise<string> => {
  // Production stores usernames lower-cased (buildUserInsert), and the login
  // lookup hashes them lower-cased to match, so the row this writes has to be
  // indexed the same way or nothing can find it again.
  const { cookie } = await createKeyedRoleSession("manager", {
    csrfToken: "mgr-csrf",
    token,
    username: rawUsername.toLowerCase(),
  });
  return cookie;
};

/**
 * Create a delivery-agent user that shares the test data key, plus a live
 * session for it. Returns the session cookie and the new user's id. When a
 * password is given the user's wrapped key is derived from it (so the real
 * login flow works); otherwise a placeholder wrapping is used. Optionally links
 * the user to logistics agents.
 */
export const createTestAgentSession = async (
  opts: {
    token?: string;
    username?: string;
    password?: string;
    agentIds?: number[];
  } = {},
): Promise<{ cookie: string; userId: number }> => {
  const token = opts.token ?? "agent-session";
  // Lower-cased for the same reason as the manager and editor helpers: the
  // login lookup hashes lower-cased, so the stored index must match.
  const username = (opts.username ?? "testagent").toLowerCase();
  const { encrypt: enc } = await import("#crypto/encryption.ts");
  const { hashPassword, hmacHash } = await import("#crypto/hashing.ts");
  const { deriveKEK, wrapKey, wrapKeyWithToken } = await import(
    "#crypto/keys.ts"
  );
  const { getOwnerDataKey } = await import("#test-utils/owner-key.ts");

  const dataKey = await getOwnerDataKey();

  // When given a password the agent is wrapped at the legacy v1 scheme with
  // kek_version defaulting to 1, so logging in as the agent exercises the
  // login-time v1→v2 migration.
  let passwordHashEnc = "";
  let userWrappedKey: string;
  if (opts.password) {
    const passwordHash = await hashPassword(opts.password);
    passwordHashEnc = await enc(passwordHash);
    userWrappedKey = await wrapKey(dataKey, await deriveKEK(passwordHash));
  } else {
    userWrappedKey = await wrapKeyWithToken(dataKey, "user-key-placeholder");
  }

  const userId = await createUserWithSession(
    username,
    {
      adminLevel: await enc("agent"),
      passwordHash: passwordHashEnc,
      usernameHash: await enc(username),
      usernameIndex: await hmacHash(username),
      wrappedDataKey: userWrappedKey,
    },
    {
      csrfToken: "agent-csrf",
      token,
      wrappedKey: await wrapKeyWithToken(dataKey, token),
    },
  );

  if (opts.agentIds && opts.agentIds.length > 0) {
    const { userAgents } = await import("#db/user-agents.ts");
    await userAgents.setIds(userId, opts.agentIds);
  }

  return { cookie: `${getSessionCookieName()}=${token}`, userId };
};

/**
 * Create an activated **editor** user plus a live session for it. Editors hold
 * no DATA_KEY, so — unlike every other role helper — both the user row's
 * `wrapped_data_key` and the session's wrapped key are null. The user has a
 * password set (so it counts as activated) but it protects no key. Mirrors the
 * real keyless editor a /join activation produces.
 */
/* jscpd:ignore-start -- role session setup preamble matching createTestAgentSession */
export const createTestEditorSession = async (
  opts: { token?: string; username?: string; password?: string } = {},
): Promise<{ cookie: string; userId: number }> => {
  const token = opts.token ?? "editor-session";
  // Production stores usernames lower-cased (buildUserInsert), so the login
  // blind-index lookup is case-insensitive; mirror that here.
  const username = (opts.username ?? "testeditor").toLowerCase();
  const password = opts.password ?? "editorpass123";
  const { encrypt: enc } = await import("#crypto/encryption.ts");
  const { hashPassword, hmacHash } = await import("#crypto/hashing.ts");
  /* jscpd:ignore-end */

  const userId = await createUserWithSession(
    username,
    {
      adminLevel: await enc("editor"),
      kekVersion: 2,
      passwordHash: await enc(await hashPassword(password)),
      usernameHash: await enc(username),
      usernameIndex: await hmacHash(username),
      wrappedDataKey: null,
    },
    { csrfToken: "editor-csrf", token, wrappedKey: null },
  );
  return { cookie: `${getSessionCookieName()}=${token}`, userId };
};

/** The status a signed-in editor gets for a GET of `path`. */
export const editorGetStatus = async (path: string): Promise<number> => {
  const { cookie } = await createTestEditorSession();
  return (await awaitTestRequest(path, { cookie })).status;
};

export const createTestApiKeyToken = async (): Promise<string> => {
  const dataKey = await getTestDataKeyForApiKey();
  const { apiKey } = await createApiKey(
    1,
    "Test API Key",
    dataKey,
    generateSecureToken,
  );
  return apiKey;
};

export const createTestApiKeyFull = async (
  name = "Test Key",
  userId = 1,
): Promise<{ apiKey: string; id: number; dataKey: CryptoKey }> => {
  const dataKey = await getTestDataKeyForApiKey();
  const { apiKey, id } = await createApiKey(
    userId,
    name,
    dataKey,
    generateSecureToken,
  );
  return { apiKey, dataKey, id };
};

export const getTestDataKeyForApiKey = async (): Promise<CryptoKey> => {
  const { getTestDataKey } = await import("#test-utils/crypto.ts");
  return getTestDataKey();
};

/** A request to `path` carrying the headers that say who is asking, plus the
 * host header the app needs. */
const requestWithProof = (
  proof: Record<string, string>,
  path: string,
  opts: RequestInit,
): Request => {
  const headers = new Headers(opts.headers);
  for (const [name, value] of Object.entries(proof)) headers.set(name, value);
  if (!headers.has("host")) headers.set("host", "localhost");
  return new Request(`http://localhost${path}`, { ...opts, headers });
};

export const requestAsApiKey = (
  path: string,
  apiKey: string,
  opts: RequestInit = {},
): Request =>
  requestWithProof({ authorization: `Bearer ${apiKey}` }, path, opts);

export const requestAsSession = (
  path: string,
  session: { cookie: string; csrfToken: string },
  opts: RequestInit = {},
): Request =>
  requestWithProof(
    { cookie: session.cookie, "x-csrf-token": session.csrfToken },
    path,
    opts,
  );

export const apiRequest = async (
  path: string,
  options: {
    method?: string;
    body?: Record<string, unknown>;
    apiKey?: string;
  } = {},
): Promise<Response> => {
  const apiKey = options.apiKey ?? (await createTestApiKeyToken());
  const method = options.method ?? "GET";
  const headers: HeadersInit =
    method !== "GET" ? { "content-type": "application/json" } : {};
  const init: RequestInit = {
    ...(method !== "GET" ? { body: JSON.stringify(options.body ?? {}) } : {}),
    headers,
    method,
  };
  return handleRequest(requestAsApiKey(path, apiKey, init));
};

export const setupListingAndLogin = async (
  overrides?: TestListingOverrides,
): Promise<{
  listing: Listing;
  cookie: string;
  csrfToken: string;
}> => {
  const { createTestListing } = await import(
    "#test-utils/db-helpers/listings.ts"
  );
  const listing = await createTestListing(overrides);
  const { cookie, csrfToken } = await getTestSession();
  return { cookie, csrfToken, listing };
};

/** POST a urlencoded form to `path` from the session holding this cookie, with
 * the signed CSRF token every form carries. */
export const postFormAs = async (
  path: string,
  cookie: string,
  data: TestFormValues = {},
): Promise<Response> => {
  const csrfToken = await signCsrfToken();
  return awaitTestRequest(path, {
    cookie,
    data: { ...data, csrfToken },
  });
};

export const adminFormPost = async (
  path: string,
  data: TestFormValues = {},
): Promise<{ response: Response; cookie: string; csrfToken: string }> => {
  // Mirror what a rendered CsrfForm sends: only the settings, features, and
  // listing-defaults forms carry settings_version, and only those routes read
  // it (a missing value there refuses the version-guarded save).
  const versioned =
    path.startsWith("/admin/settings") ||
    path.startsWith("/admin/features/") ||
    path === "/admin/listing-defaults";
  let version: string | undefined;
  if (versioned) {
    const { settings } = await import("#db/settings.ts");
    await settings.loadKeys([]);
    version = String(settings.version);
  }
  const { cookie, csrfToken } = await getTestSession();
  const response = await awaitTestRequest(path, {
    cookie,
    data: {
      csrfToken,
      ...(version !== undefined ? { settingsVersion: version } : {}),
      ...data,
    },
  });
  return { cookie, csrfToken, response };
};

export const adminMultipartPost = async (
  path: string,
  data: TestFormValues = {},
  file?: {
    name: string;
    fieldName: string;
    data: Uint8Array;
    contentType: string;
  },
): Promise<{ response: Response; cookie: string; csrfToken: string }> => {
  const { cookie, csrfToken } = await getTestSession();
  const response = await handleRequest(
    mockMultipartRequest(path, { csrfToken, ...data }, cookie, file),
  );
  return { cookie, csrfToken, response };
};

export const adminGet = async (path: string): Promise<Response> => {
  const { cookie } = await getTestSession();
  return awaitTestRequest(path, { cookie });
};

/** Curried helper for group-action GET pages: returns a function that fetches
 *  `/admin/groups/:id/<action>`, asserts 200, and returns the HTML body. The
 *  two concrete actions (duplicate, deactivate) share this structure — curry
 *  with the action name to create each specialisation. */
export const getGroupActionForm =
  (action: string) =>
  async (groupId: number): Promise<string> => {
    const { expect } = await import("@std/expect");
    const response = await adminGet(`/admin/groups/${groupId}/${action}`);
    const html = await response.text();
    expect(response.status).toBe(200);
    return html;
  };
