/**
 * Cookie session and API key authentication.
 */

import { unwrapKeyWithToken } from "#crypto/keys.ts";
import { knownPart, type PagePart, projectPart } from "#db/fill-together.ts";
import {
  deleteSession,
  getSessionWithUser,
  sessionWithUserPart,
} from "#db/sessions.ts";
import { decryptAdminLevel } from "#db/users.ts";
import { apiKeyLimiter } from "#features/api-keys/attempts.ts";
import { readApiKeyAuth, touchApiKeyLastUsed } from "#features/api-keys/db.ts";
import { parseCookies } from "#features/http/url.ts";
import { getSessionCookieName } from "#shared/cookies.ts";
import { signCsrfToken } from "#shared/csrf.ts";
import { ErrorCode, logError } from "#shared/logger/index.ts";
import { nowMs } from "#shared/now.ts";
import { addPendingWork } from "#shared/pending-work.ts";
import {
  currentRequestStore,
  getRequestClientIp,
  writeRequestField,
} from "#shared/request/context.ts";
import { getCachedSession, setCachedSession } from "#shared/session/context.ts";
import { getSettingsNagItemsForOwner } from "#shared/settings/owner-nags.ts";
import type { AuthSession } from "./index.ts";

/** Report a session or API key whose user no longer exists. */
const reportMissingAuthUser = (missingDetail: string): null => {
  logError({ code: ErrorCode.AUTH_INVALID_SESSION, detail: missingDetail });
  return null;
};

/** Drop the cached session and delete the stored session row when given. */
const invalidateSession = async (token?: string): Promise<null> => {
  if (token) await deleteSession(token);
  setCachedSession(null);
  return null;
};

/** Preload the cookie session in a caller's batch so `getAuthenticatedSession`
 * reuses it without a second round trip. */
export const cookieSessionLookupPart = async (
  request: Request,
): Promise<PagePart<void>> => {
  const cookieName = getSessionCookieName();
  const token = parseCookies(request).get(cookieName);
  if (!token) return knownPart(undefined);
  return projectPart(await sessionWithUserPart(token), (found) => {
    writeRequestField("adminSessionLookup", { cookieName, found, token });
  });
};

/**
 * Return the authenticated cookie session, or null when absent or invalid.
 * Loads user fields, decrypts the admin role, and caches the result.
 */
export const getAuthenticatedSession = async (
  request: Request,
): Promise<AuthSession | null> => {
  const cached = getCachedSession("cookie");
  if (cached !== undefined) return cached;

  // Site settings can select a different cookie from the request host.
  const cookieName = getSessionCookieName();
  const lookup = currentRequestStore()?.adminSessionLookup;
  const selected = lookup?.cookieName === cookieName ? lookup : undefined;
  const token = selected?.token ?? parseCookies(request).get(cookieName);
  if (!token) return invalidateSession();

  const found = selected ? selected.found : await getSessionWithUser(token);
  if (!found) return invalidateSession();
  const { session, user } = found;

  if (session.expires < nowMs()) return invalidateSession(token);

  if (!user) {
    reportMissingAuthUser("Session references non-existent user, invalidating");
    return invalidateSession(token);
  }

  const adminLevel = await decryptAdminLevel(user);
  await signCsrfToken();

  const result: AuthSession = {
    adminLevel,
    token,
    userId: session.userId,
    wrappedDataKey: session.wrappedDataKey,
    ...(adminLevel === "owner"
      ? { settingsNagItems: await getSettingsNagItemsForOwner() }
      : {}),
  };

  setCachedSession(result);
  return result;
};

/** Extract a Bearer token from the Authorization header. */
export const getBearerToken = (request: Request): string | null => {
  const auth = request.headers.get("authorization");
  if (!auth?.startsWith("Bearer ")) return null;
  return auth.slice(7);
};

/**
 * Authenticate a request via an API key Bearer token.
 * API key authentication skips CSRF checks because the key is the secret.
 */
export const getAuthenticatedApiKey = async (
  request: Request,
): Promise<AuthSession | null> => {
  const token = getBearerToken(request);
  if (!token) return null;

  const cached = getCachedSession("apiKey");
  if (cached?.token === token) return cached;

  // Throttle failed guesses per IP. Once an IP locks out, every token fails
  // until the lockout expires.
  const ip = getRequestClientIp();
  const { apiKey: apiKeyRow, limited } = await readApiKeyAuth(ip, token);
  if (limited) {
    logError({
      code: ErrorCode.AUTH_INVALID_SESSION,
      detail: "API key authentication rate limited",
    });
    return null;
  }

  if (!apiKeyRow) {
    await apiKeyLimiter.record(ip);
    logError({
      code: ErrorCode.AUTH_INVALID_SESSION,
      detail: "Bearer token does not match any API key",
    });
    return null;
  }

  if (apiKeyRow.adminLevel === null) {
    return reportMissingAuthUser("API key references non-existent user");
  }

  try {
    await unwrapKeyWithToken(apiKeyRow.wrappedDataKey, token);
  } catch {
    logError({
      code: ErrorCode.AUTH_INVALID_SESSION,
      detail: "API key wrapped data key corrupted",
    });
    return null;
  }

  const adminLevel = await decryptAdminLevel({
    adminLevel: apiKeyRow.adminLevel,
  });

  // Queue the last-used timestamp update as background work.
  addPendingWork(
    touchApiKeyLastUsed(apiKeyRow.id).catch(() => {
      // A stats write must never fail the request.
    }),
  );

  const result: AuthSession = {
    adminLevel,
    token,
    userId: apiKeyRow.userId,
    wrappedDataKey: apiKeyRow.wrappedDataKey,
  };
  setCachedSession(result, "apiKey");
  return result;
};
