import { t } from "#i18n";
import { settingsGroupTabs } from "#shared/admin-pages.ts";
import {
  type SettingsGroupKey,
  settingsGroupLabelKey,
  settingsThemeHref,
} from "#shared/admin-surface/settings-groups.ts";
import type { FormParams } from "#shared/form-data.ts";
import { LogisticsAgentsPanel } from "#templates/admin/logistics.tsx";
import { navCtx } from "#templates/admin/nav.tsx";
import { settingsPage } from "#templates/admin/settings/page-shell.tsx";
import type { SettingsPageState } from "#templates/admin/settings.tsx";
import type { AdvancedSettingsPageState } from "#templates/admin/settings-advanced.tsx";
import { settingsThemeForms } from "#templates/admin/settings-theme-forms.tsx";
import { advancedThemeForms } from "#templates/admin/settings-theme-forms-advanced.tsx";
import { ProseTitle } from "#templates/components/prose-titled.tsx";
import { SettingsTabs } from "#templates/components/settings-tabs.tsx";
import type { AdminSession, LogisticsAgent } from "#types";

export type SettingsThemeState = {
  advanced: AdvancedSettingsPageState;
  logisticsAgents?: LogisticsAgent[];
  /** @unread-fields dynamic-read: LogisticsAgentsPanel renders the error and
   *  the submitted form values. */
  logisticsCreateError?: { error: string; values: FormParams };
  settings: SettingsPageState;
};

/** One theme page: its forms, then its linked pages as tabs or links. */
export const adminSettingsThemePage = (
  session: AdminSession,
  group: SettingsGroupKey,
  state: SettingsThemeState,
): string => {
  const label = t(settingsGroupLabelKey(group));
  const ctx = navCtx(session.adminLevel);
  const tabs = settingsGroupTabs(group, settingsThemeHref(group))(ctx, t);
  const body = (
    <>
      <ProseTitle as="div" level={1} title={label} />
      {tabs === null ? null : <SettingsTabs tabs={tabs} />}
      {group === "offerings" ? null : (
        <article>
          <aside>
            <p>{t("settings.advanced.warning")}</p>
          </aside>
        </article>
      )}
      {settingsThemeForms(group, state.settings)}
      {group === "bookings" ? (
        <LogisticsAgentsPanel
          agents={state.logisticsAgents ?? []}
          createError={state.logisticsCreateError}
        />
      ) : null}
      {advancedThemeForms(group, state.advanced)}
    </>
  );
  return settingsPage(
    label,
    "settings",
    settingsThemeHref(group),
  )(
    session,
    state.settings.theme,
  )(body);
};
