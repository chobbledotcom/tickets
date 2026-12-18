/**
 * Admin password settings route - POST /admin/settings (change password).
 */

import { logActivity } from "#db/activity-log.ts";
import { settings } from "#db/settings.ts";
import { getUserById, verifyUserPassword } from "#db/users.ts";
import { t } from "#i18n";
import { settingsPost } from "#routes/admin/settings/helpers.ts";
import { formPolicyAt } from "#routes/route-gates.ts";
import { clearSessionCookie } from "#shared/cookies.ts";
import { requireValue } from "#shared/required-value.ts";
import { ok } from "#shared/response.ts";
import { settingsPagePath } from "#shared/settings/pages.ts";
import { getChangePasswordForm } from "#templates/fields/admin.ts";

/**
 * Handle POST /admin/settings - change password (owner only)
 */
export const handleAdminSettingsPost = settingsPost({
  auth: formPolicyAt("settings"),
  formId: "settings-password",
  redirectTo: settingsPagePath("account"),
})(async (form, errorPage, session) => {
  const validation = getChangePasswordForm().validate(form);
  if (!validation.valid) {
    return errorPage(validation.error);
  }
  const { currentPassword, newPassword } = validation.values;

  // Load current user (guaranteed to exist since session was just validated)
  const user = requireValue(
    await getUserById(session.userId),
    `User ${session.userId} does not exist`,
  );

  const passwordHash = await verifyUserPassword(user, currentPassword);
  if (!passwordHash) {
    return errorPage(t("error.current_password_incorrect"));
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
    return errorPage(t("error.password_update_failed"));
  }

  await logActivity("Password changed");
  return ok("/admin", t("success.password_changed"), {
    cookie: clearSessionCookie(),
  });
});
