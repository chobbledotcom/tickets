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
import { needsSettingsVersion } from "#shared/settings/endpoints.ts";
import { awaitTestRequest, testPageHtml } from "#test-utils/app-request.ts";
import { sessionCookieOf } from "#test-utils/assertions/redirect.ts";
import { extractCsrfToken, extractInputValue } from "#test-utils/csrf.ts";
import type { TestListingOverrides } from "#test-utils/factories.ts";
import type { TestFormValues } from "#test-utils/form-values.ts";
import {
  getInternalTestSession,
  setTestSession,
  TEST_ADMIN_PASSWORD,
  TEST_ADMIN_USERNAME,
} from "#test-utils/internal.ts";
import { mockAdminLoginRequest } from "#test-utils/mocks.ts";
import { mockMultipartRequest, mockRequest } from "#test-utils/request.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import {
  createKeyedRoleSession,
  createRoleSession,
} from "#test-utils/role-sessions.ts";
import { getSetupState } from "#test-utils/test-state.ts";
import type { Listing } from "#types";

const sessionTokenOf = (cookie: string): string =>
  requireValue(
    cookie.match(new RegExp(`${getSessionCookieName()}=([^;]+)`))?.[1],
    "The test cookie has no session token.",
  );

export const testCsrfToken = async (cookie?: string): Promise<string> =>
  cookie === undefined
    ? (await getTestSession()).csrfToken
    : signCsrfToken(sessionTokenOf(cookie));

export const testSessionProof = async (cookie: string) => ({
  cookie,
  csrfToken: await testCsrfToken(cookie),
});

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
    sessionCookieOf(loginResponse),
    "No session cookie in login response",
  );
  return testSessionProof(cookie);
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
    const session = await testSessionProof(cached.cookie);
    setTestSession(session);
    return session;
  }

  const session = await loginAsAdmin();
  setTestSession(session);
  return session;
};

export const testCookie = async (): Promise<string> =>
  (await getTestSession()).cookie;

/** Build an owner AuthSession from the live test admin session row. */
export const getTestAuthSession = async (): Promise<AuthSession> => {
  const token = sessionTokenOf(await testCookie());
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
  const { cookie } = await createKeyedRoleSession("manager", {
    csrfToken: "mgr-csrf",
    token,
    username: rawUsername,
  });
  return cookie;
};

/**
 * Create a delivery-agent user that shares the test data key, plus a live
 * session for it. Returns the session cookie and the new user's id. Optionally
 * links the user to logistics agents.
 */
export const createTestAgentSession = async (
  opts: {
    token?: string;
    username?: string;
    password?: string;
    agentIds?: number[];
  } = {},
): Promise<{ cookie: string; userId: number }> => {
  const session = await createRoleSession({
    csrfToken: "agent-csrf",
    keyed: true,
    password: opts.password,
    role: "agent",
    token: opts.token ?? "agent-session",
    username: opts.username ?? "testagent",
  });
  if (opts.agentIds && opts.agentIds.length > 0) {
    const { userAgents } = await import("#db/user-agents.ts");
    await userAgents.setIds(session.userId, opts.agentIds);
  }
  return session;
};

/**
 * Create an activated **editor** user plus a live session for it. Editors hold
 * no DATA_KEY, mirroring the real keyless editor a /join activation produces.
 */
export const createTestEditorSession = (
  opts: { token?: string; username?: string; password?: string } = {},
): Promise<{ cookie: string; userId: number }> =>
  createRoleSession({
    csrfToken: "editor-csrf",
    keyed: false,
    password: opts.password ?? "editorpass123",
    role: "editor",
    token: opts.token ?? "editor-session",
    username: opts.username ?? "testeditor",
  });

/** The status a signed-in editor gets for a GET of `path`. */
export const editorGetStatus = async (path: string): Promise<number> => {
  const { cookie } = await createTestEditorSession();
  return (await awaitTestRequest(path, { cookie })).status;
};

export const createTestApiKeyToken = async (): Promise<string> =>
  (await createTestApiKeyFull("Test API Key")).apiKey;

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

/** A request to `path` carrying the headers that say who is asking. */
const requestWithProof = (
  proof: Record<string, string>,
  path: string,
  opts: RequestInit,
): Request => {
  const headers = new Headers(opts.headers);
  for (const [name, value] of Object.entries(proof)) headers.set(name, value);
  return mockRequest(path, { ...opts, headers });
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

/** Read the revision from the same form that the operator opens. */
const editRevision = async (path: string, cookie: string) => {
  const page = await awaitTestRequest(path, { cookie });
  return extractInputValue(await page.text(), "reviewedItem");
};

export const listingRevision = async (id: number) =>
  editRevision(`/admin/listing/${id}/edit`, await testCookie());

const reviewField = async (
  path: string,
  cookie: string,
  data: TestFormValues,
) => {
  if ("reviewedItem" in data) return;
  const page = path.replace(
    /^(\/admin\/(?:attributes|logistics|questions)\/\d+)\/edit$/,
    "$1",
  );
  return page !== path ||
    /^\/admin\/(?:listing|groups|holidays|modifiers)\/\d+\/edit$/.test(path)
    ? { reviewedItem: await editRevision(page, cookie) }
    : undefined;
};

/** POST a urlencoded form to `path` from the session holding this cookie, with
 * the signed CSRF token every form carries. */
export const postFormAs = async (
  path: string,
  cookie: string,
  data: TestFormValues = {},
): Promise<Response> => {
  const csrfToken = await testCsrfToken(cookie);
  return awaitTestRequest(path, {
    cookie,
    data: { ...(await reviewField(path, cookie, data)), ...data, csrfToken },
  });
};

export const adminFormPost = async (
  path: string,
  data: TestFormValues = {},
): Promise<{ response: Response; cookie: string; csrfToken: string }> => {
  let version: string | undefined;
  if (needsSettingsVersion(path)) {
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
      ...(await reviewField(path, cookie, data)),
      ...data,
    },
  });
  return { cookie, csrfToken, response };
};

export const postMultipartAs = async (
  path: string,
  cookie: string,
  data: TestFormValues,
  file?: Parameters<typeof mockMultipartRequest>[3],
): Promise<Response> => {
  const csrfToken = await testCsrfToken(cookie);
  return handleRequest(
    mockMultipartRequest(
      path,
      { ...(await reviewField(path, cookie, data)), ...data, csrfToken },
      cookie,
      file,
    ),
  );
};

export const adminMultipartPost = async (
  path: string,
  data: TestFormValues = {},
  file?: Parameters<typeof mockMultipartRequest>[3],
): Promise<{ response: Response; cookie: string; csrfToken: string }> => {
  const { cookie, csrfToken } = await getTestSession();
  const response = await handleRequest(
    mockMultipartRequest(
      path,
      { csrfToken, ...(await reviewField(path, cookie, data)), ...data },
      cookie,
      file,
    ),
  );
  return { cookie, csrfToken, response };
};

export const adminGet = async (path: string): Promise<Response> => {
  const { cookie } = await getTestSession();
  return awaitTestRequest(path, { cookie });
};

/** Curried helper for group-action GET pages: fetches
 *  `/admin/groups/:id/<action>`, asserts 200, and returns the HTML body. */
export const getGroupActionForm =
  (action: string) =>
  async (groupId: number): Promise<string> => {
    const { expect } = await import("@std/expect");
    const response = await adminGet(`/admin/groups/${groupId}/${action}`);
    const html = await response.text();
    expect(response.status).toBe(200);
    return html;
  };
