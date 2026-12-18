// effects: pure
/**
 * Admin login page template
 */

import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { isDemoMode } from "#shared/demo/mode.ts";
import { Flash } from "#shared/forms/flash.tsx";
import { ReturnUrlField } from "#shared/return-url-field.tsx";
import {
  flashProps,
  renderAdminPageSpec,
} from "#templates/admin/admin-page-spec.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { getLoginForm } from "#templates/fields/admin.ts";
import { layoutPage } from "#templates/layout-page.tsx";
import type { AdminSession } from "#types";

export const agentAccessPausedPage = (session: AdminSession): string =>
  renderAdminPageSpec({
    body: <p>{t("login.agent_paused.message")}</p>,
    route: "home",
    session,
    staff: {},
    title: t("login.agent_paused.title"),
  });

/**
 * Admin login page. `returnPath` is the validated page login returns to. It
 * is a hidden field in the form, so a failed attempt keeps it.
 */
export const adminLoginPage = (
  error?: string,
  returnPath?: string | null,
): string =>
  layoutPage(
    t("login.title"),
    // The marker clears the scanner's stored guest lists when this page
    // loads: signing out must not leave a door's names on a shared device.
    <div data-clears-scanner-storage>
      <Flash {...flashProps(error)} />
      <AdminSaveForm
        action="/admin/login"
        legend={t("login.title")}
        submitIcon="log-in"
        submitLabel={t("login.submit")}
      >
        <Raw html={getLoginForm().render()} />
        <ReturnUrlField returnUrl={returnPath ?? undefined} />
      </AdminSaveForm>
      {isDemoMode() && (
        <p>
          <a href="/demo/reset">{t("login.reset_database")}</a>
        </p>
      )}
    </div>,
  );
