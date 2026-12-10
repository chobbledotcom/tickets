import { t } from "#i18n";
import type { SettingsTab } from "#shared/admin-pages.ts";
import { TabStrip } from "#templates/components/tab-strip.tsx";

/** The links of one theme, in the order a reader follows them. */
export const SettingsTabs = ({
  tabs,
}: {
  tabs: readonly SettingsTab[];
}): JSX.Element => (
  <TabStrip label={t("nav.settings_group.tabs_label")} tabs={tabs} />
);
