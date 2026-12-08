// effects: pure
/**
 * Admin logout confirmation page template.
 */

import { t } from "#i18n";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import type { AdminSession } from "#types";

export const adminLogoutPage = (session: AdminSession): string =>
  renderAdminPageSpec({
    body: (
      <section aria-labelledby="logout-confirm-heading">
        <div class="prose">
          <h2 id="logout-confirm-heading">{t("logout.confirm_heading")}</h2>
          <p>{t("logout.confirm_body")}</p>
        </div>
        <AdminSaveForm
          action="/admin/logout"
          class="one-button"
          layout="inline"
          submitClass="secondary"
          submitIcon="log-out"
          submitLabel={t("nav.logout")}
        />
      </section>
    ),
    route: "logout",
    session,
    staff: { heading: <h1>{t("logout.title")}</h1> },
    title: t("logout.title"),
  });
