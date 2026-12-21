// effects: pure
/**
 * Join (invite) page templates
 */

import { t } from "#i18n";
import { Flash } from "#shared/forms/flash.tsx";
import { SuccessCompletePage } from "#templates/components/success-complete-page.tsx";
import { getJoinForm } from "#templates/fields/admin.ts";
import { simplePublicPage } from "#templates/public/prose-page.tsx";
import { AuthFormPage } from "#templates/setup.tsx";

/**
 * Join page - set password for invited user
 */
export const joinPage = (
  code: string,
  username: string | null,
  error?: string,
): string =>
  AuthFormPage({
    action: `/join/${code}`,
    children: [<button type="submit">{t("join.set_password.submit")}</button>],
    error,
    formHtml: getJoinForm().render(),
    heading:
      username === null
        ? t("join.set_password.title")
        : t("join.set_password.welcome", { username }),
    intro: t("join.set_password.instructions"),
    title: t("join.set_password.title"),
  });

/**
 * Join complete page - password set and account self-activated, ready to log in
 */
/* jscpd:ignore-start -- declarative SuccessCompletePage call matching setup.tsx */
export const joinCompletePage = (): string =>
  SuccessCompletePage({
    heading: t("join.success.heading"),
    loginLink: t("join.success.login_link"),
    messages: [t("join.success.message"), t("join.success.ready")],
    title: t("join.success.title"),
  });
/* jscpd:ignore-end */

/**
 * Join error page - invalid or expired invite
 */
export const joinErrorPage = (message: string): string =>
  simplePublicPage(
    t("join.invalid.title"),
    t("join.invalid.heading"),
    "system",
  )(<Flash error={message} />);
