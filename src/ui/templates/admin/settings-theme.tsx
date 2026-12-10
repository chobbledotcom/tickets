import { t } from "#i18n";
import {
  settingsGroupMembers,
  settingsGroupTabs,
} from "#shared/admin-pages.ts";
import {
  type SettingsGroupKey,
  settingsGroupLabelKey,
  settingsThemeHref,
} from "#shared/admin-surface/settings-groups.ts";
import { navCtx } from "#templates/admin/nav.tsx";
import { settingsPage } from "#templates/admin/settings/page-shell.tsx";
import type { SettingsPageState } from "#templates/admin/settings.tsx";
import type { AdvancedSettingsPageState } from "#templates/admin/settings-advanced.tsx";
import { settingsThemeForms } from "#templates/admin/settings-theme-forms.tsx";
import { advancedThemeForms } from "#templates/admin/settings-theme-forms-advanced.tsx";
import { ProseTitle } from "#templates/components/prose-titled.tsx";
import {
  SettingsMemberLinks,
  SettingsTabs,
} from "#templates/components/settings-tabs.tsx";
import type { AdminSession } from "#types";

export type SettingsThemeState = {
  advanced: AdvancedSettingsPageState;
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
  const members = settingsGroupMembers(group, ctx, t);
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
      {advancedThemeForms(group, state.advanced)}
      {tabs === null && members.length > 0 ? (
        <SettingsMemberLinks members={members} />
      ) : null}
    </>
  );
  return settingsPage(label, "settings")(session, state.settings.theme)(body);
};
