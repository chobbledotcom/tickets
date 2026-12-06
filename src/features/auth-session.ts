/**
 * Cookie session and API key authentication.
 */

import { unwrapKeyWithToken } from "#crypto/keys.ts";
import { apiKeyLimiter } from "#db/api-key-attempts.ts";
import { getApiKeyByToken, touchApiKeyLastUsed } from "#db/api-keys.ts";
import { deleteSession, getSessionWithUser } from "#db/sessions.ts";
import {
  decryptAdminLevel,
  getUserAuthFieldsById,
  type UserAuthFields,
} from "#db/users.ts";
import type { AuthSession } from "#routes/auth.ts";
import { parseCookies } from "#routes/url.ts";
import { getSessionCookieName } from "#shared/cookies.ts";
import { signCsrfToken } from "#shared/csrf.ts";
import { ErrorCode, logError } from "#shared/logger.ts";
import { nowMs } from "#shared/now.ts";
import { addPendingWork } from "#shared/pending-work.ts";
import { getRequestClientIp } from "#shared/request-context.ts";
import { getCachedSession, setCachedSession } from "#shared/session-context.ts";
import { getSettingsNagItemsForOwner } from "#shared/settings-nags.ts";

/** Report a session or API key whose user no longer exists. */
const reportMissingAuthUser = (missingDetail: string): null => {
  logError({ code: ErrorCode.AUTH_INVALID_SESSION, detail: missingDetail });
  return null;
};

/** Load user auth fields for an API key, or log and return null. */
const loadAuthUserFields = async (
  userId: number,
  missingDetail: string,
): Promise<UserAuthFields | null> =>
  (await getUserAuthFieldsById(userId)) ?? reportMissingAuthUser(missingDetail);

/** Drop the cached session and delete the stored session row when given. */
const invalidateSession = async (token?: string): Promise<null> => {
  if (token) await deleteSession(token);
  setCachedSession(null);
  return null;
};

/**
 * Return the authenticated cookie session, or null when absent or invalid.
 * Loads user fields, decrypts the admin role, and caches the result.
 */
export const getAuthenticatedSession = async (
  request: Request,
): Promise<AuthSession | null> => {
  const cached = getCachedSession();
  if (cached !== undefined) return cached;

  const cookies = parseCookies(request);
  const token = cookies.get(getSessionCookieName());
  if (!token) return invalidateSession();

  const found = await getSessionWithUser(token);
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

  // Throttle failed guesses per IP. Once an IP locks out, every token fails
  // until the lockout expires.
  const ip = getRequestClientIp();
  if (await apiKeyLimiter.isLimited(ip)) {
    logError({
      code: ErrorCode.AUTH_INVALID_SESSION,
      detail: "API key authentication rate limited",
    });
    return null;
  }

  const apiKeyRow = await getApiKeyByToken(token);
  if (!apiKeyRow) {
    await apiKeyLimiter.record(ip);
    logError({
      code: ErrorCode.AUTH_INVALID_SESSION,
      detail: "Bearer token does not match any API key",
    });
    return null;
  }

  const user = await loadAuthUserFields(
    apiKeyRow.userId,
    "API key references non-existent user",
  );
  if (!user) return null;

  try {
    await unwrapKeyWithToken(apiKeyRow.wrappedDataKey, token);
  } catch {
    logError({
      code: ErrorCode.AUTH_INVALID_SESSION,
      detail: "API key wrapped data key corrupted",
    });
    return null;
  }

  const adminLevel = await decryptAdminLevel(user);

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
  setCachedSession(result);
  return result;
};
