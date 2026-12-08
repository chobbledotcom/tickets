/**
 * Seed data page template - lets admins populate the database with sample data
 */

import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import {
  type FlashPageRenderer,
  renderAdminPageSpec,
} from "#templates/admin/admin-page-spec.tsx";
import { BackButton } from "#templates/components/actions.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { seedsForm } from "#templates/fields/seeds.ts";

/** Seed data admin page */
export const adminSeedsPage: FlashPageRenderer = (session, error, success) =>
  renderAdminPageSpec({
    body: (
      <>
        <AdminSaveForm
          action="/admin/seeds"
          legend={t("admin.seeds.heading")}
          submitIcon="plus"
          submitLabel={t("admin.seeds.submit")}
        >
          <p>{t("admin.seeds.intro")}</p>
          <Raw html={seedsForm.render()} />
        </AdminSaveForm>

        <p>
          <BackButton href="/admin">{t("admin.seeds.back")}</BackButton>
        </p>
      </>
    ),
    flash: { error, success },
    route: "seeds",
    session,
    title: t("admin.seeds.title"),
  });
