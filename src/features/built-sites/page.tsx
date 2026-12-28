/** The owner-only tabbed page for one built site. Expensive provider and
 * database checks belong to their own tabs, so ordinary edits do not run them. */

import { projectPart } from "#db/fill-together.ts";
import { addPageImageUrls } from "#db/image-urls.ts";
import type { PageCtx } from "#features/admin/entity-pages.ts";
import {
  type EditEntityPage,
  panelTab,
} from "#features/admin/entity-write-tab.ts";
import { recordPanelPage } from "#features/admin/record-edit-page.ts";
import { t } from "#i18n";
import {
  type FlankingNav,
  wrapAroundNeighbours,
} from "#shared/entity-pages/core.ts";
import { savedFormValueOrNull } from "#shared/forms/saved-data.ts";
import { loadSiteSecretsStatus } from "#shared/site-secrets.ts";
import { loadSiteSupportMessage } from "#shared/site-support-message.ts";
import { uptimeKumaMonitorService } from "#shared/uptime-kuma/monitors.ts";
import { Icon, type IconName } from "#templates/components/actions.tsx";
import { BuiltSiteEditPanel } from "./admin-templates.tsx";
import { DatabaseKeySection } from "./database-key-template.tsx";
import { allBuiltSitesPart } from "./db.ts";
import { MaintenancePanel, SecretsPanel } from "./panels.tsx";
import { builtSiteRecord } from "./record.ts";
import { renewalPanelFor } from "./renewal-panels.tsx";
import { SupportMessagePanel } from "./support-message-template.tsx";
import type { BuiltSite } from "./types.ts";

const renewalTab = panelTab<BuiltSite>(
  "renewal",
  "built_sites.renewal_title",
  (site) => Promise.resolve(renewalPanelFor(site)),
);

/** A tab whose panel loads its own data: the read-then-render shape the
 * Secrets, Maintenance, and Support message tabs share. */
const loadedPanelTab = <Data,>(
  slug: string,
  labelKey: string,
  load: (site: BuiltSite) => Promise<Data>,
  render: (site: BuiltSite, data: Data) => JSX.Element,
) =>
  panelTab<BuiltSite>(slug, labelKey, async (site) =>
    render(site, await load(site)),
  );

const secretsTab = loadedPanelTab(
  "secrets",
  "built_sites.secrets_title",
  loadSiteSecretsStatus,
  (site, view) => (
    <>
      <SecretsPanel site={site} view={view} />
      <DatabaseKeySection site={site} />
    </>
  ),
);

const maintenanceTab = loadedPanelTab(
  "maintenance",
  "built_sites.maintenance_title",
  (site) => uptimeKumaMonitorService.load(site),
  (site, monitor) => <MaintenancePanel monitor={monitor} site={site} />,
);

const supportMessageTab = loadedPanelTab(
  "support-message",
  "built_sites.support_message_title",
  async (site) => {
    const message = await loadSiteSupportMessage(site);
    // The panel renders the stashed draft when one exists. That includes
    // the read-failed case, where only the draft renders, so the page's
    // image table must carry the draft's img#N references too.
    await addPageImageUrls([
      savedFormValueOrNull("supportMessage"),
      message.ok ? message.value : null,
    ]);
    return { message };
  },
  (site, { message }) => <SupportMessagePanel site={site} state={message} />,
);

/** One pager arrow, named for the site it lands on. */
const BuiltSitePagerLink = ({
  icon,
  labelKey,
  site,
  slug,
}: {
  icon: IconName;
  labelKey: "built_sites.pager_previous" | "built_sites.pager_next";
  site: BuiltSite;
  slug: string;
}): JSX.Element => (
  <a
    aria-label={t(labelKey)}
    href={builtSitePage.path(site.id, slug)}
    title={site.name}
  >
    <Icon name={icon} />
  </a>
);

/** One pager arrow for the site it lands on. Null when no neighbouring site
 * sits on that side — the list holds only this site. */
const pagerArrow = (
  neighbour: BuiltSite | null,
  icon: IconName,
  labelKey: "built_sites.pager_previous" | "built_sites.pager_next",
  ctx: PageCtx,
): JSX.Element | null =>
  neighbour === null ? null : (
    <BuiltSitePagerLink
      icon={icon}
      labelKey={labelKey}
      site={neighbour}
      slug={ctx.activeTabSlug}
    />
  );

/** The ← site name → arrows over the built-sites list, wrap-around so the
 * owner can cycle every site without falling off the end. Each arrow keeps
 * the current tab, so checking every site's Support message stays at one
 * click per site.
 */
const builtSitePagerNavPart = () =>
  projectPart(
    allBuiltSitesPart(),
    (all) =>
      (site: BuiltSite, ctx: PageCtx): FlankingNav => {
        const neighbours = wrapAroundNeighbours(
          all,
          (listed: BuiltSite) => listed.id === site.id,
        );
        return {
          after: pagerArrow(
            neighbours.next,
            "arrow-right",
            "built_sites.pager_next",
            ctx,
          ),
          before: pagerArrow(
            neighbours.previous,
            "arrow-left",
            "built_sites.pager_previous",
            ctx,
          ),
        };
      },
  );

export const builtSitePage: EditEntityPage<BuiltSite> = recordPanelPage(
  builtSiteRecord,
  (site, submitted) => <BuiltSiteEditPanel site={site} {...submitted} />,
  {
    deleteLabelKey: "built_sites.delete_this_site",
    extraTabs: [renewalTab, maintenanceTab, secretsTab, supportMessageTab],
    guide: true,
    titleNavPart: builtSitePagerNavPart,
  },
);
