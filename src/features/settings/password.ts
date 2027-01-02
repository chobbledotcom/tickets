/**
 * Admin password settings route - POST /admin/settings (change password).
 * Owner-only access enforced via settingsRoute.
 */

import { settings } from "#db/settings.ts";
import { getUserById, verifyUserPassword } from "#db/users.ts";
import { t } from "#i18n";
import { clearSessionCookie } from "#shared/cookies.ts";
import { requireValue } from "#shared/required-value.ts";
import { ok } from "#shared/response/index.ts";
import { requireRequestSession } from "#shared/session/context.ts";
import { getChangePasswordForm } from "#templates/fields/admin.ts";
import { validatedSettingsPageRoute } from "./helpers.ts";

/**
 * Handle POST /admin/settings - change password (owner only)
 */
export const handleAdminSettingsPost = validatedSettingsPageRoute(
  "account",
  getChangePasswordForm,
  "settings-password",
  async ({ currentPassword, newPassword }, errorPage) => {
    const session = requireRequestSession();

    // Load current user (guaranteed to exist since session was just validated)
    const user = requireValue(
      await getUserById(session.userId),
      `User ${session.userId} does not exist`,
    );

    const passwordHash = await verifyUserPassword(user, currentPassword);
    if (!passwordHash) {
      return errorPage(
        t("error.current_password_incorrect"),
        "settings-password",
      );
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
      return errorPage(t("error.password_update_failed"), "settings-password");
    }

    return ok("/admin", t("success.password_changed"), {
      cookie: clearSessionCookie(),
    });
  },
);
