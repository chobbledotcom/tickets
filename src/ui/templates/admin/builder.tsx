// effects: pure
/**
 * Admin builder page template — create new Tickets instances
 */

import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { getDefaultDbProvider } from "#shared/config.ts";
import { siteBaseUrl } from "#shared/site-address.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { AdminFieldset } from "#templates/components/admin-fieldset.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { NewTabUrl } from "#templates/components/new-tab-link.tsx";
import { ProseSection } from "#templates/components/prose-section.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import { builderForm } from "#templates/fields/builder.ts";
import type { AdminSession } from "#types";

export type BuiltSiteDisplay = {
  name: string;
  siteUrl: string;
  created: string;
};

const builtSitesTable = defineTable<BuiltSiteDisplay>([
  translatedTableColumn("common.name", (site) => site.name),
  translatedTableColumn("builder.table_url", (site) => (
    <NewTabUrl url={siteBaseUrl(site.siteUrl)} />
  )),
  translatedTableColumn("builder.table_built", (site) => site.created),
]);

/** Form to create a new site */
const BuilderForm = (): JSX.Element => (
  <AdminSaveForm
    action="/admin/builder"
    id="builder-form"
    layout="sections"
    submitIcon="hammer"
    submitLabel={t("builder.build_site_button")}
  >
    <AdminFieldset legend={t("builder.create_new_site")}>
      <p>{t("builder.create_description")}</p>
      <Raw html={builderForm.render({ dbProvider: getDefaultDbProvider() })} />
    </AdminFieldset>
    <AdminFieldset legend={t("fields.built_site.assignable")}>
      <label>
        <input name="assignable" type="checkbox" value="1" />
        {t("builder.available_for_assignment")}
      </label>
      <small>{t("builder.available_for_assignment_help")}</small>
    </AdminFieldset>
  </AdminSaveForm>
);

/** Table showing previously built sites */
const BuiltSitesTable = ({
  sites,
}: {
  sites: BuiltSiteDisplay[];
}): JSX.Element =>
  sites.length === 0 ? (
    <p>
      <em>{t("builder.no_sites_yet")}</em>
    </p>
  ) : (
    renderTable(builtSitesTable, sites)
  );

const renderBody = (sites: BuiltSiteDisplay[]): JSX.Element => (
  <>
    <h2>{t("builder.site_builder_title")}</h2>

    <BuilderForm />

    <ProseSection
      footer={<BuiltSitesTable sites={sites} />}
      title={t("builder.built_sites_title")}
    />
  </>
);

/** Admin builder page. */
export const adminBuilderPage = (
  session: AdminSession,
  sites: BuiltSiteDisplay[],
  error?: string,
  success?: string,
): string =>
  renderAdminPageSpec<BuiltSiteDisplay[]>({
    body: renderBody(sites),
    flash: { error, success },
    // The builder is a Settings page that the sub-nav does not link. It marks
    // the Settings landing.
    guide: "built-sites",
    route: "settings",
    session,
    title: t("builder.site_builder_title"),
  });
