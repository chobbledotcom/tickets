import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import {
  SETTINGS_GROUPS,
  type SettingsGroupKey,
  settingsGroupLabelKey,
} from "#shared/admin-surface/settings-groups.ts";

/** One themed block of settings forms. */
export const SettingsGroup = ({
  children,
  group,
}: {
  children: Child;
  group: SettingsGroupKey;
}): JSX.Element => {
  const headingId = `settings-group-${group}`;
  return (
    <section aria-labelledby={headingId} class="settings-group">
      <h2 id={headingId}>{t(settingsGroupLabelKey(group))}</h2>
      {children}
    </section>
  );
};

/** Render the page's groups in theme order. A page leaves out a group it does
 *  not use. */
export const SettingsGroups = ({
  groups,
}: {
  groups: Partial<Record<SettingsGroupKey, Child>>;
}): JSX.Element => (
  <>
    {SETTINGS_GROUPS.map(({ key }) => {
      const content = groups[key];
      return content === undefined ? null : (
        <SettingsGroup group={key}>{content}</SettingsGroup>
      );
    })}
  </>
);
