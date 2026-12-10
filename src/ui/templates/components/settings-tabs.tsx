import { t } from "#i18n";
import type { SettingsLink, SettingsTab } from "#shared/admin-pages.ts";
import { LinkItems, TabStrip } from "#templates/components/tab-strip.tsx";

/** The links of one theme, in the order a reader follows them. */
export const SettingsTabs = ({
  tabs,
}: {
  tabs: readonly SettingsTab[];
}): JSX.Element => (
  <TabStrip label={t("nav.settings_group.tabs_label")} tabs={tabs} />
);

/** A small list of links for a theme that has too few pages for tabs. */
export const SettingsMemberLinks = ({
  members,
}: {
  members: readonly SettingsLink[];
}): JSX.Element => (
  <ul class="settings-theme-links">
    <LinkItems links={members} />
  </ul>
);
