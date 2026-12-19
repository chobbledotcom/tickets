/**
 * Admin password settings route - POST /admin/settings (change password).
 * Owner-only access enforced via createAuthedFormRoute.
 */

import { logActivity } from "#db/activity-log.ts";
import { settings } from "#db/settings.ts";
import { getUserById, verifyUserPassword } from "#db/users.ts";
import { t } from "#i18n";
import { OWNER_FORM } from "#routes/auth.ts";
import { errorRedirect } from "#routes/response.ts";
import { createAuthedFormRoute } from "#shared/app-forms.ts";
import { clearSessionCookie } from "#shared/cookies.ts";
import { requireValue } from "#shared/required-value.ts";
import { ok } from "#shared/response.ts";
import { settingsPagePath } from "#shared/settings/pages.ts";
import { getChangePasswordForm } from "#templates/fields/admin.ts";

const ACCOUNT_PATH = settingsPagePath("account");
const PASSWORD_FORM_ID = "settings-password";

const passwordError = (error: string): Response =>
  errorRedirect(ACCOUNT_PATH, error, PASSWORD_FORM_ID);

/**
 * Handle POST /admin/settings - change password (owner only)
 */
const changePasswordRoute = createAuthedFormRoute({
  auth: OWNER_FORM,
  errorRedirect: ACCOUNT_PATH,
  form: getChangePasswordForm,
  formId: PASSWORD_FORM_ID,
  onValid: async ({ session, values: { currentPassword, newPassword } }) => {
    // Load current user (guaranteed to exist since session was just validated)
    const user = requireValue(
      await getUserById(session.userId),
      `User ${session.userId} does not exist`,
    );

    const passwordHash = await verifyUserPassword(user, currentPassword);
    if (!passwordHash) {
      return passwordError(t("error.current_password_incorrect"));
    }

    const success = await settings.updateUserPassword(session.userId, {
      newPassword,
      oldKekVersion: user.kekVersion,
      oldPassword: currentPassword,
      oldPasswordHash: passwordHash,
      oldWrappedDataKey: requireValue(
        user.wrappedDataKey,
        "Active user has no wrapped data key",
      ),
    });
    if (!success) {
      return passwordError(t("error.password_update_failed"));
    }

    await logActivity("Password changed");
    return ok("/admin", t("success.password_changed"), {
      cookie: clearSessionCookie(),
    });
  },
});

export const handleAdminSettingsPost = (request: Request): Promise<Response> =>
  changePasswordRoute(request, {});
