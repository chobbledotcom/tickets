// effects: pure
/**
 * Shared admin navigation.
 *
 * The schema supplies the top links and the sub-nav for each active level.
 * This module reads the feature flags and passes the menu to `leveledNav`.
 */

import { settingsRead } from "#db/settings/read.ts";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { isSupportEnabled } from "#shared/admin-email.ts";
import { adminNavigation } from "#shared/admin-pages.ts";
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
import { isStorageEnabled } from "#shared/storage/config.ts";
import { markAdminFooter } from "#templates/admin/footer.tsx";
import { SettingsNagBanner } from "#templates/admin/settings-nag-banner.tsx";
import { leveledNav, nodeLis } from "#templates/components/nav.tsx";
import type { AdminLevel, AdminSession } from "#types";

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
export const navCtx = (adminLevel: AdminLevel): AdminSurfaceContext => ({
  adminLevel,
  builder: isBuilderEnabled(),
  enabledFeatures: settingsRead.features,
  isReadOnly: isReadOnly(),
  storage: isStorageEnabled(),
  support: isSupportEnabled(),
});

interface AdminNavProps {
  active: NavActive;
  activeHref?: string | undefined;
  session: AdminSession;
}

/**
 * The admin navigation derives the menu from the route that the page names.
 */
export const AdminNav = ({
  active,
  activeHref,
  session,
}: AdminNavProps): JSX.Element => {
  // Flag this render as an admin page so the Layout emits the admin footer
  // (Chobble link, optional debug menu, and the logout button).
  markAdminFooter(session.adminLevel);
  const ctx = navCtx(session.adminLevel);
  const { levels, root } = adminNavigation(active, ctx, t, activeHref);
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
}: AdminNavProps): JSX.Element | null =>
  session.adminLevel === "agent" ? null : (
    <AdminNav active={active} session={session} />
  );
