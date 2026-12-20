// effects: pure
/**
 * Shared admin navigation.
 *
 * The schema supplies the top links and the sub-nav for each active level.
 * This module reads the live surface context and passes the menu to `leveledNav`.
 */

import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { adminNavigation } from "#shared/admin-pages.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import type { NavActive } from "#shared/admin-surface/faces.ts";
import {
  getReadOnlyCutoffIso,
  getRenewalUrl,
  isReadOnlyWarning,
  isUpdateInProgress,
} from "#shared/read-only-mode.ts";
import { adminSurfaceContext } from "#shared/site-features.ts";
import { markAdminFooter } from "#templates/admin/footer.tsx";
import { SettingsNagBanner } from "#templates/admin/settings-nag-banner.tsx";
import { leveledNav, nodeLis } from "#templates/components/nav.tsx";
import type { AdminSession } from "#types";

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

interface AdminNavProps {
  active: NavActive;
  session: AdminSession;
  surface?: AdminSurfaceContext | undefined;
}

/**
 * The admin navigation derives the menu from the route that the page names.
 */
export const AdminNav = ({
  active,
  session,
  surface,
}: AdminNavProps): JSX.Element => {
  const ctx = surface ?? adminSurfaceContext(session.adminLevel);
  // Flag this render as an admin page so the Layout emits the admin footer
  // (Chobble link, optional debug menu, and the logout button).
  markAdminFooter(ctx);
  const { levels, root } = adminNavigation(active, ctx, t);
  return (
    <>
      {renderReadOnlyBanner(
        isUpdateInProgress(),
        ctx.isReadOnly,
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
        rootLis: (nested) => nodeLis(root, nested),
      })}
    </>
  );
};

/** Staff navigation for pages that agents can also open with their own header. */
export const StaffAdminNav = ({
  active,
  session,
  surface,
}: AdminNavProps): JSX.Element | null =>
  session.adminLevel === "agent" ? null : (
    <AdminNav active={active} session={session} surface={surface} />
  );
