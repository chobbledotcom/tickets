// effects: pure
/**
 * Shared admin navigation.
 *
 * AdminNav builds the menu from one schema (`#shared/admin-pages.ts`). It
 * renders the top-level links plus the active section's sub-nav. Pure schema
 * folds decide which links and sections are visible for the viewer's role and
 * feature flags. This module evaluates those flags at render time, resolves
 * i18n label keys, and renders through the shared `leveledNav` renderer.
 */

import { settingsRead } from "#db/settings/read.ts";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { isSupportEnabled } from "#shared/admin-email.ts";
import {
  type NavLink,
  type NavSection,
  visibleSections,
  visibleTopLevel,
} from "#shared/admin-pages.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import type { NavActive } from "#shared/admin-surface/faces.ts";
import { isBuilderEnabled } from "#shared/config.ts";
import {
  getReadOnlyCutoffIso,
  getRenewalUrl,
  isReadOnly,
  isReadOnlyWarning,
  isUpdateInProgress,
} from "#shared/read-only-mode.ts";
import type { NavLevel, NavNode } from "#shared/site-pages/types.ts";
import { isStorageEnabled } from "#shared/storage/config.ts";
import { markAdminFooter } from "#templates/admin/footer.tsx";
import { SettingsNagBanner } from "#templates/admin/settings-nag-banner.tsx";
import { leveledNav, nodeLis } from "#templates/components/nav.tsx";
import type { AdminLevel, AdminSession, LabeledLink } from "#types";

/** The route to resolve highlighting from, for either `NavActive` shape. */
const activeRoute = (active: NavActive): string =>
  typeof active === "string" ? active : active.section;

/** True when a page is merely *within* a section (a detail or child page)
 * rather than on a section route. It highlights the section's top link without
 * showing a sub-nav. */
const isWithinSection = (active: NavActive): boolean =>
  typeof active !== "string";

/** Resolve a schema link's labelKey to a display label. */
const resolveLink = ({ href, labelKey }: NavLink): LabeledLink => ({
  href,
  label: t(labelKey),
});

/** The resolved menu for the active section: which top-level link to highlight,
 * an accessible name for its sub-nav, and its items. */
interface Section {
  items: LabeledLink[];
  /** Accessible name for this section's sub-nav (mobile) landmark. */
  label: string;
  /** Top-level link highlighted for this section (the page can live deeper). */
  topHref: string;
}

/** Resolve a schema section to a renderable section (labels resolved). */
const resolveSectionItems = (sec: NavSection): Section => ({
  items: sec.items.map(resolveLink),
  label: t(sec.labelKey),
  topHref: sec.topHref,
});

/** The " — Renew" link appended to a read-only/warning banner, or an empty
 *  string when there is no renewal URL to point at. */
const renewalBannerLink = (renewalUrl: string | null): string =>
  renewalUrl ? ` — <a href="${renewalUrl}">${t("nav.readonly.renew")}</a>` : "";

/** Render read-only or warning banner with optional renewal URL */
const renderReadOnlyBanner = (
  updating: boolean,
  readOnly: boolean,
  warning: boolean,
  cutoffIso: string | null,
  renewalUrl: string | null,
): JSX.Element | null => {
  // No renewal link while an update runs: the renewal form is a blocked
  // write during that window.
  if (updating) {
    return (
      <Raw
        html={`<div class="read-only-banner">${t("nav.readonly.updating")}</div>`}
      />
    );
  }
  if (readOnly) {
    const link = renewalBannerLink(renewalUrl);
    return (
      <Raw
        html={`<div class="read-only-banner">${t(
          "nav.readonly.banner",
        )}${link}</div>`}
      />
    );
  }
  if (warning) {
    const link = renewalBannerLink(renewalUrl);
    const dateStr = new Date(String(cutoffIso)).toLocaleDateString();
    const msg = dateStr
      ? `${t("nav.readonly.expires", { date: dateStr })}${link}`
      : `${t("nav.readonly.expiring")}${link}`;
    return <Raw html={`<div class="read-only-banner-warning">${msg}</div>`} />;
  }
  return null;
};

/** Evaluate all feature flags once per nav render, producing the pure context
 * the schema folds consume. This is the thin IO shell around
 * `admin-pages.ts` — the schema knows nothing about settings, env, or storage. */
const navCtx = (adminLevel: AdminLevel): AdminSurfaceContext => ({
  adminLevel,
  builder: isBuilderEnabled(),
  enabledFeatures: settingsRead.features,
  isReadOnly: isReadOnly(),
  storage: isStorageEnabled(),
  support: isSupportEnabled(),
});

/** A section owns the active route when it matches the landing link or a
 * sub-nav link (for example an "Add X" or settings sub-page). */
const ownsActive = (candidate: Section, active: string): boolean =>
  candidate.topHref === active ||
  candidate.items.some((item) => item.href === active);

/** Resolve which section (and sub-nav) the active route belongs to. Pages pass
 * their own route as `active`. A landing route (for example /admin/settings)
 * highlights the section's top-level link. A deeper route (like
 * /admin/listing/new or /admin/privacy) also highlights that sub-nav link (see
 * `sectionLevels`). */
const resolveSection = (
  active: string,
  ctx: AdminSurfaceContext,
): Section | null =>
  visibleSections(ctx)
    .map(resolveSectionItems)
    .find((candidate) => ownsActive(candidate, active)) ?? null;

/** Lift the plain link schema into leveled-nav nodes. Every admin link is live
 * because the schema omits links the viewer's role cannot open. The `highlight`
 * path marks the section's top link at the root level. In the sub-nav, it marks
 * the exact sub-page (for example an "Add X"). */
const toNodes = (items: LabeledLink[], highlight: string): NavNode[] =>
  items.map((item) => ({
    ...item,
    active: item.href === highlight,
    live: true,
  }));

/** The section's sub-nav as the model's submenu levels — one level, or none.
 *
 * A page deep in a section (session list, settings sub-page, site editor tab)
 * passes the section's route as `active`. We cannot tell it apart from the
 * landing page by `active` alone. Highlighting the matching sub-item lights
 * the landing link on every such page. We only highlight a sub-item when
 * `active` is more specific than the section route (such as a create page).
 * The section itself is already highlighted on the top-level bar. */
const sectionLevels = (
  sectionItems: Section | null,
  active: string,
): NavLevel[] => {
  if (!sectionItems) return [];
  const subHighlight = active === sectionItems.topHref ? "" : active;
  // Never repeat the section's own landing link inside its sub-nav. The
  // top-level bar already carries it, so the submenu shows only pages *within*
  // the section (Add, Import, sub-pages). A "repeat" shares the same
  // destination and name, so drop sub-items matching both href and label. That
  // keeps distinct landing tabs (for example Site's "Homepage" on /admin/site)
  // while removing duplicates like Listings→Listings.
  const subItems = sectionItems.items.filter(
    (item) =>
      !(
        item.href === sectionItems.topHref && item.label === sectionItems.label
      ),
  );
  // The model never carries an empty level, because every rendered <ul> must
  // have children. A section with no sub-pages (for example an "Add"-only
  // section in read-only mode) contributes no submenu.
  if (subItems.length === 0) return [];
  return [
    {
      label: sectionItems.label,
      nodes: toNodes(subItems, subHighlight),
    },
  ];
};

interface AdminNavProps {
  active: NavActive;
  session: AdminSession;
}

/**
 * Universal admin navigation - shown at the top of every admin page. It owns
 * the section sub-nav itself, derived from `active`, so pages only say which
 * route they are on. Users and Settings links are owner-only.
 */
export const AdminNav = ({ session, active }: AdminNavProps): JSX.Element => {
  // Flag this render as an admin page so the Layout emits the admin footer
  // (Chobble link, optional debug menu, and the logout button).
  markAdminFooter(session.adminLevel);
  const route = activeRoute(active);
  const ctx = navCtx(session.adminLevel);
  const activeSection = resolveSection(route, ctx);
  const highlight = activeSection?.topHref ?? route;
  const rootNodes = toNodes(visibleTopLevel(ctx).map(resolveLink), highlight);
  // A page merely *within* a section highlights its top link but shows no
  // sub-nav. The section's "Add" create link does not belong on a single-item
  // detail page.
  const levels = isWithinSection(active)
    ? []
    : sectionLevels(activeSection, route);
  return (
    <>
      {renderReadOnlyBanner(
        isUpdateInProgress(),
        isReadOnly(),
        isReadOnlyWarning(),
        getReadOnlyCutoffIso(),
        getRenewalUrl(),
      )}
      {session.adminLevel === "owner" && (
        <SettingsNagBanner
          {...(session.settingsNagItems !== undefined
            ? { items: session.settingsNagItems }
            : {})}
        />
      )}
      {leveledNav({
        id: "main-nav",
        label: t("nav.admin"),
        levels,
        rootLis: (nested) => nodeLis(rootNodes, nested),
      })}
    </>
  );
};

/** Staff navigation for pages that agents can also open with their own header. */
export const StaffAdminNav = ({
  active,
  session,
}: AdminNavProps): JSX.Element | null =>
  session.adminLevel === "agent" ? null : (
    <AdminNav active={active} session={session} />
  );
