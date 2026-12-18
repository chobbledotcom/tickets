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
import {
  adminLoginPageHref,
  adminReturnPath,
} from "#routes/admin/login-return.ts";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import {
  ANY_USER_FORM,
  anyUserPage,
  withAuth,
  withOptionalSession,
} from "#routes/auth.ts";
import { parseFormData } from "#routes/csrf.ts";
import { redirect } from "#routes/response.ts";
import { parseCookies } from "#routes/url.ts";
import { adminLandingPathOrNull } from "#shared/admin-pages.ts";
import {
  buildSessionCookie,
  clearSessionCookie,
  getSessionCookieName,
} from "#shared/cookies.ts";
import { verifySignedCsrfToken } from "#shared/csrf.ts";
import { nowMs } from "#shared/now.ts";
import { getRequestClientIp } from "#shared/request-context.ts";
import { fail, ok } from "#shared/response.ts";
import { adminSurfaceContext } from "#shared/site-features.ts";
import { getSkipLoginDelay } from "#shared/test-overrides.ts";
import { DAY_MS } from "#shared/time-constants.ts";
import { adminLogoutPage } from "#templates/admin/logout.tsx";
import { getLoginForm } from "#templates/fields/admin.ts";
import type { AdminLevel } from "#types";

/** Random delay between 100-200ms to prevent timing attacks */
const randomDelay = (): Promise<void> =>
  getSkipLoginDelay()
    ? Promise.resolve()
    : new Promise((resolve) => setTimeout(resolve, 100 + Math.random() * 100));

/** A saved return address cannot send an agent back to a disabled run sheet. */
const loginTarget = (level: AdminLevel, returnPath: string | null): string => {
  const landing = adminLandingPathOrNull(adminSurfaceContext(level));
  return landing === null ? "/admin" : (returnPath ?? landing);
};

/** The session wraps the data key under its token. Editors have no key. */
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
    loginTarget(adminLevel, returnPath),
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

  // Validate login CSRF token (signed token pattern)
  const csrfForm = form.getString("csrfToken");
  if (!csrfForm || !(await verifySignedCsrfToken(csrfForm))) {
    return fail(adminLoginPageHref(returnPath), t("error.csrf_invalid"));
  }

  const clientIp = getRequestClientIp();

  if (await loginLimiter.isLimited(clientIp)) {
    return fail(adminLoginPageHref(returnPath), t("error.too_many_attempts"));
  }

  // A failed credential check also logs the user out of any existing
  // session, so the redirect lands on the login page (not the dashboard).
  const existingToken = parseCookies(request).get(getSessionCookieName());
  const failedCredentialsRedirect = async (): Promise<Response> => {
    await loginLimiter.record(clientIp);
    if (existingToken) await deleteSession(existingToken);
    return fail(adminLoginPageHref(returnPath), t("error.login_failed"), {
      ...(existingToken ? { cookie: clearSessionCookie() } : {}),
    });
  };

  const validation = getLoginForm().validate(form);

  if (!validation.valid) {
    return fail(adminLoginPageHref(returnPath), validation.error);
  }

  const { username, password } = validation.values;

  const user = await getUserByUsername(username);
  if (!user) return failedCredentialsRedirect();

  const passwordHash = await verifyUserPassword(user, password);
  if (!passwordHash) return failedCredentialsRedirect();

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
    return fail(
      adminLoginPageHref(returnPath),
      t("error.account_not_activated"),
    );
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
  if (!dataKey) return failedCredentialsRedirect();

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
          loginTarget(session.adminLevel, null),
          t("success.already_logged_in"),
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
