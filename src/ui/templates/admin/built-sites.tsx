import { type BuiltSite, DEFAULT_UPDATE_TIER } from "#db/built-sites/types.ts";
import { t } from "#i18n";
import type { BuiltSitesSort } from "#shared/built-sites-list.ts";
import type { FormRenderValuesFor } from "#shared/forms/definition.ts";
import { booleanToCheckbox } from "#shared/forms/values.ts";
import { builtSiteRecord } from "#shared/records/built-sites.ts";
import { visitSiteUrl } from "#shared/site-address.ts";
import { editPanel } from "#templates/admin/admin-page.tsx";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import {
  BuiltSitesListActions,
  BuiltSitesListBody,
} from "#templates/admin/built-sites/list-parts.tsx";
import { recordDeletePage, recordName } from "#templates/admin/delete-page.tsx";
import {
  defineRecordPages,
  groupedRecordFields,
} from "#templates/admin/resource-pages.tsx";
import { adminSaveFormComponent } from "#templates/components/admin-form.tsx";
import { getBuiltSiteForm } from "#templates/fields/admin.ts";
import type { AdminSession, ListingWithCount } from "#types";

export const adminBuiltSitesPage = (
  sites: BuiltSite[],
  session: AdminSession,
  successMessage?: string,
  renewalTiers: ListingWithCount[] = [],
  sort: BuiltSitesSort = "name",
): string => {
  const hostingIds = sites
    .filter((site) => site.hostingId && site.hostingProvider === "bunny")
    .map((site) => site.hostingId)
    .join("|");

  return renderAdminPageSpec({
    actions: <BuiltSitesListActions />,
    body: (
      <BuiltSitesListBody
        hostingIds={hostingIds}
        renewalTiers={renewalTiers}
        sites={sites}
        sort={sort}
      />
    ),
    flash: { success: successMessage },
    guide: true,
    route: "builtSites",
    session,
    title: t("built_sites.list_title"),
  });
};

/* jscpd:ignore-start -- field-by-field BuiltSite form default map */
export const builtSiteToFieldValues = (
  site?: BuiltSite,
): Record<string, string | number | null> => ({
  assignable: booleanToCheckbox(!!site?.assignable),
  dbProvider: site?.dbProvider ?? "bunny",
  dbToken: site?.dbToken ?? "",
  dbUrl: site?.dbUrl ?? "",
  hostingId: site?.hostingId ?? "",
  hostingProvider: site?.hostingProvider ?? "bunny",
  name: site?.name ?? "",
  siteUrl: site?.siteUrl ?? "",
  updates: site?.updates ?? DEFAULT_UPDATE_TIER,
});
/* jscpd:ignore-end */

/* jscpd:ignore-start -- static data, not code */
const SITE_SECTIONS = {
  assignable: "nav.site",
  dbProvider: "fields.built_site.db_provider",
  dbToken: "fields.built_site.db_provider",
  dbUrl: "fields.built_site.db_provider",
  hostingId: "fields.built_site.hosting_provider",
  hostingProvider: "fields.built_site.hosting_provider",
  name: "nav.site",
  siteUrl: "nav.site",
  updates: "built_sites.table_updates",
} as const;
/* jscpd:ignore-end */

const siteFields = (
  site?: BuiltSite,
  values?: BuiltSiteRenderValues,
): JSX.Element => {
  const visitUrl = site && visitSiteUrl(site.siteUrl);
  return groupedRecordFields(
    getBuiltSiteForm(visitUrl).fields,
    ({ name }) => SITE_SECTIONS[name],
    values ?? (site && builtSiteToFieldValues(site)),
  );
};

/** The built-site create page. The list page takes its sort and the renewal
 *  tiers, so it stays outside the record pages. */
export const builtSitePages = defineRecordPages(builtSiteRecord, {
  fieldLayout: "sections",
  renderFields: () => siteFields(),
});

type BuiltSiteRenderValues = FormRenderValuesFor<
  ReturnType<typeof getBuiltSiteForm>["fields"]
>;

const BuiltSiteSaveForm = adminSaveFormComponent<{
  action: string;
  children: JSX.Element;
}>(({ children }) => ({
  children,
  layout: "sections",
  submitLabel: t("common.save_changes"),
}));

/** The entity page's ordinary Edit tab, including rejected submitted values. */
interface BuiltSiteEditPanelProps {
  error?: string | undefined;
  site: BuiltSite;
  values?: BuiltSiteRenderValues;
}

export const BuiltSiteEditPanel = ({
  error,
  site,
  values,
}: BuiltSiteEditPanelProps): JSX.Element =>
  editPanel(error)(
    <BuiltSiteSaveForm action={`/admin/built-sites/${site.id}/edit`}>
      {siteFields(site, values)}
    </BuiltSiteSaveForm>,
  );

export const adminBuiltSiteDeletePage = recordDeletePage<BuiltSite>(
  "builtSiteDelete",
  {
    name: recordName,
  },
);
