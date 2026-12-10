import { t } from "#i18n";
import {
  SETTINGS_GROUPS,
  settingsGroupMenuLabelKey,
  settingsThemeHref,
} from "#shared/admin-surface/settings-groups.ts";
import {
  SettingsPageIntro,
  settingsPage,
} from "#templates/admin/settings/page-shell.tsx";
import { LinkItems } from "#templates/components/tab-strip.tsx";
import type { AdminSession, Theme } from "#types";

const SettingsIndexBody = (): JSX.Element => (
  <>
    <SettingsPageIntro
      intro={t("settings.index_intro")}
      title={t("settings.title")}
    />
    <ul class="settings-theme-links">
      <LinkItems
        links={SETTINGS_GROUPS.map(({ key }) => ({
          href: settingsThemeHref(key),
          label: t(settingsGroupMenuLabelKey(key)),
        }))}
      />
    </ul>
  </>
);

/** The Settings landing page: one link to each theme page. */
export const adminSettingsIndexPage = (
  session: AdminSession,
  theme: Theme,
): string =>
  settingsPage(t("settings.title"), "settings")(session, theme)(
    <SettingsIndexBody />,
  );
