import {
  deriveKEK,
  deriveKEKFromPassword,
  unwrapKey,
  wrapKeyWithToken,
} from "#crypto/keys.ts";
import type { PasswordHash, WrappedKey } from "#crypto/sealed.ts";
import { generateSecureToken } from "#crypto/utils.ts";
import { clearLoginAttempts, loginLimiter } from "#db/login-attempts.ts";
import { createSession, deleteSession } from "#db/sessions.ts";
import { migrateUserToV2Kek } from "#db/user-activation.ts";
import {
  decryptAdminLevel,
  getUserByUsername,
  verifyUserPassword,
} from "#db/users.ts";
import { t } from "#i18n";
import { loginResponse } from "#routes/admin/dashboard.ts";
import { adminReturnPath } from "#routes/admin/login-return.ts";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import {
  ANY_USER_FORM,
  anyUserPage,
  withAuth,
  withOptionalSession,
} from "#routes/auth.ts";
import { authFailure } from "#routes/auth-failures.ts";
import { getAuthenticatedSession } from "#routes/auth-session.ts";
import { parseFormData } from "#routes/csrf.ts";
import { htmlResponse, redirect, withCookie } from "#routes/response.ts";
import { adminLandingPath } from "#shared/admin-pages.ts";
import { buildSessionCookie, clearSessionCookie } from "#shared/cookies.ts";
import { signCsrfToken, verifySignedCsrfToken } from "#shared/csrf.ts";
import { FormParams } from "#shared/form-data.ts";
import { setSavedFormData } from "#shared/forms/saved-data.ts";
import { nowMs } from "#shared/now.ts";
import { getRequestClientIp } from "#shared/request-context.ts";
import { ok } from "#shared/response.ts";
import { getSkipLoginDelay } from "#shared/test-overrides.ts";
import { DAY_MS } from "#shared/time-constants.ts";
import { adminLoginPage } from "#templates/admin/login.tsx";
import { adminLogoutPage } from "#templates/admin/logout.tsx";
import { getLoginForm } from "#templates/fields/admin.ts";
import type { AdminLevel } from "#types";

/** Random delay between 100-200ms to prevent timing attacks */
const randomDelay = (): Promise<void> =>
  getSkipLoginDelay()
    ? Promise.resolve()
    : new Promise((resolve) => setTimeout(resolve, 100 + Math.random() * 100));

/** Create a session and redirect to the page login is returning to, or to the
 * user's landing page when there is no safe target. Delivery agents go to
 * their run sheet, editors to listings, staff to the dashboard. When the
 * user holds a DATA_KEY, the session wraps it under the session token, so the
 * private key can be derived later. The keyless editor gets a null wrap and so
 * can never derive the private key. */
const createLoginSession = async (
  dataKey: CryptoKey | null,
  userId: number,
  adminLevel: AdminLevel,
  returnPath: string | null,
): Promise<Response> => {
  const token = generateSecureToken();
  const csrfToken = generateSecureToken();
  const expires = nowMs() + DAY_MS;
  const wrappedDataKey = dataKey
    ? await wrapKeyWithToken(dataKey, token)
    : null;

  await createSession(token, csrfToken, expires, wrappedDataKey, userId);

  return redirect(
    returnPath ?? adminLandingPath(adminLevel),
    t("success.logged_in"),
    true,
    {
      cookie: buildSessionCookie(token),
    },
  );
};

/** Unwrap DATA_KEY with the user's KEK scheme, or return null on a mismatch. */
const unwrapUserDataKey = async (
  wrappedDataKey: WrappedKey,
  kekVersion: number,
  password: string,
  passwordHash: PasswordHash,
): Promise<CryptoKey | null> => {
  try {
    const kek =
      kekVersion >= 2
        ? await deriveKEKFromPassword(password, passwordHash)
        : await deriveKEK(passwordHash);
    return await unwrapKey(wrappedDataKey, kek);
  } catch {
    // KEK mismatch. This cannot happen when password verification passed.
    return null;
  }
};

/**
 * Handle POST /admin/login
 */
const handleAdminLogin = async (
  request: Request,
  _params: Record<string, never>,
): Promise<Response> => {
  await randomDelay();

  const form = await parseFormData(request);

  // Where a successful login sends the user: the page the login form named,
  // or the role's landing page. The validator refuses every off-site shape.
  const returnPath = adminReturnPath(form.getString("returnUrl"));

  // A failed login can close a live session, so it needs that session's proof.
  const sessionToken = (await getAuthenticatedSession(request))?.token;
  const csrfForm = form.getString("csrfToken");
  if (!(await verifySignedCsrfToken(csrfForm, { sessionToken }))) {
    return authFailure("html", "invalid-csrf");
  }

  const refused = async (
    message: string,
    status: number,
    closeSession = false,
  ): Promise<Response> => {
    await signCsrfToken(closeSession ? undefined : sessionToken);
    setSavedFormData(new FormParams({ username: form.get("username") ?? "" }));
    const response = htmlResponse(adminLoginPage(message, returnPath), status);
    return closeSession ? withCookie(response, clearSessionCookie()) : response;
  };

  const clientIp = getRequestClientIp();
  if (await loginLimiter.isLimited(clientIp)) {
    return refused(t("error.too_many_attempts"), 429);
  }
  const failedCredentials = async (): Promise<Response> => {
    await loginLimiter.record(clientIp);
    if (sessionToken) await deleteSession(sessionToken);
    return refused(t("error.login_failed"), 422, sessionToken !== undefined);
  };

  const validation = getLoginForm().validate(form);

  if (!validation.valid) {
    return refused(validation.error, 422);
  }

  const { username, password } = validation.values;

  const user = await getUserByUsername(username);
  if (!user) return failedCredentials();

  const passwordHash = await verifyUserPassword(user, password);
  if (!passwordHash) return failedCredentials();

  await clearLoginAttempts(clientIp);

  const adminLevel = await decryptAdminLevel(user);

  // Editors are activated without a DATA_KEY, so a missing wrap is normal for
  // them — give them a keyless session (no private key derivable). For every
  // other role a missing wrap means the account was never activated. Password
  // verification has already passed, so an editor reaching here has set a
  // password and is genuinely active.
  if (!user.wrappedDataKey) {
    if (adminLevel === "editor") {
      return createLoginSession(null, user.id, adminLevel, returnPath);
    }
    return refused(t("error.account_not_activated"), 403);
  }

  // Unwrap DATA_KEY with the user's KEK scheme. Version 2 derives the KEK
  // from the raw password, so the wrap cannot be reproduced from a DB dump.
  // Version 1 (legacy) derives it from the stored hash. A correct password is
  // the only thing that makes either unwrap succeed.
  const dataKey = await unwrapUserDataKey(
    user.wrappedDataKey,
    user.kekVersion,
    password,
    passwordHash,
  );
  if (!dataKey) return failedCredentials();

  // Upgrade a legacy wrap to the password-bound scheme now that we hold the raw
  // password — closes the DB-dump-recoverable path for this user going forward.
  if (user.kekVersion < 2) {
    await migrateUserToV2Kek(user.id, dataKey, password, passwordHash);
  }

  return createLoginSession(dataKey, user.id, adminLevel, returnPath);
};

const handleAdminLogout = (request: Request): Promise<Response> =>
  withAuth(request, ANY_USER_FORM, async (session) => {
    await deleteSession(session.token);
    return ok("/admin", t("success.logged_out"), {
      cookie: clearSessionCookie(),
    });
  });

const handleLoginGet = (request: Request): Promise<Response> =>
  withOptionalSession(request, (session) =>
    session
      ? ok(
          adminLandingPath(session.adminLevel),
          t("success.already_logged_in"),
          { status: 302 },
        )
      : loginResponse(request),
  );

const handleLogoutGet = anyUserPage((session) => adminLogoutPage(session));

export const adminHandlers = defineAdminRoutes({
  "GET /admin/login": handleLoginGet,
  "GET /admin/logout": handleLogoutGet,
  "POST /admin/login": handleAdminLogin,
  "POST /admin/logout": handleAdminLogout,
});
