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
import type { FormParams } from "#shared/form-data.ts";
import { requireValue } from "#shared/required-value.ts";
import { ok } from "#shared/response.ts";
import { settingsPagePath } from "#shared/settings/pages.ts";
import { getChangePasswordForm } from "#templates/fields/admin.ts";

/**
 * Validate change password form data
 */
type ChangePasswordValidation =
  | { valid: true; currentPassword: string; newPassword: string }
  | { valid: false; error: string };

const validateChangePasswordForm = (
  form: FormParams,
): ChangePasswordValidation => {
  const validation = getChangePasswordForm().validate(form);
  if (!validation.valid) {
    return validation;
  }

  const { currentPassword, newPassword, newPasswordConfirm } =
    validation.values;

  if (newPassword.length < 8) {
    return {
      error: t("error.new_password_min"),
      valid: false,
    };
  }
  if (newPassword !== newPasswordConfirm) {
    return { error: t("error.new_passwords_mismatch"), valid: false };
  }

  return {
    currentPassword,
    newPassword,
    valid: true,
  };
};

/**
 * Handle POST /admin/settings - change password (owner only)
 */
export const handleAdminSettingsPost = settingsPost({
  auth: formPolicyAt("settings"),
  redirectTo: settingsPagePath("account"),
})(async (form, errorPage, session) => {
  const validation = validateChangePasswordForm(form);
  if (!validation.valid) {
    return errorPage(validation.error, "settings-password");
  }

  // Load current user (guaranteed to exist since session was just validated)
  const user = requireValue(
    await getUserById(session.userId),
    `User ${session.userId} does not exist`,
  );

  const passwordHash = await verifyUserPassword(
    user,
    validation.currentPassword,
  );
  if (!passwordHash) {
    return errorPage(
      t("error.current_password_incorrect"),
      "settings-password",
    );
  }

  const success = await settings.updateUserPassword(session.userId, {
    newPassword: validation.newPassword,
    oldKekVersion: user.kekVersion,
    oldPassword: validation.currentPassword,
    oldPasswordHash: passwordHash,
    oldWrappedDataKey: requireValue(
      user.wrappedDataKey,
      "Active user has no wrapped data key",
    ),
  });
  if (!success) {
    return errorPage(t("error.password_update_failed"), "settings-password");
  }

  await logActivity("Password changed");
  return ok("/admin", t("success.password_changed"), {
    cookie: clearSessionCookie(),
  });
});
