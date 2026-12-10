// effects: pure
/**
 * The themes that group the settings pages and their menu, in reading order.
 * One list gives the menu, the pages, and the headings the same words.
 */

import { requiredMapValue } from "#fp";

/* jscpd:ignore-start -- static data, not code */
export const SETTINGS_GROUPS = [
  { key: "offerings", labelKey: "nav.settings_group.offerings" },
  { key: "money", labelKey: "nav.settings_group.money" },
  { key: "messages", labelKey: "nav.settings_group.messages" },
  { key: "bookings", labelKey: "nav.settings_group.bookings" },
  { key: "look", labelKey: "nav.settings_group.look" },
  { key: "address", labelKey: "nav.settings_group.address" },
  { key: "admin", labelKey: "nav.settings_group.admin" },
  { key: "care", labelKey: "nav.settings_group.care" },
] as const;
/* jscpd:ignore-end */

export type SettingsGroupKey = (typeof SETTINGS_GROUPS)[number]["key"];

const LABEL_KEY_BY_GROUP = new Map<SettingsGroupKey, string>(
  SETTINGS_GROUPS.map(({ key, labelKey }): [SettingsGroupKey, string] => [
    key,
    labelKey,
  ]),
);

/** A menu label that differs from the theme page's own label. */
const MENU_LABEL_KEY_BY_GROUP: Partial<Record<SettingsGroupKey, string>> = {
  offerings: "nav.settings_group.offerings_menu",
};

/** The catalog key for one group's label. */
export const settingsGroupLabelKey = (group: SettingsGroupKey): string =>
  requiredMapValue(LABEL_KEY_BY_GROUP, group);

/** The catalog key for one group's menu link. */
export const settingsGroupMenuLabelKey = (group: SettingsGroupKey): string =>
  MENU_LABEL_KEY_BY_GROUP[group] ?? settingsGroupLabelKey(group);

/** The page that holds one theme's settings. */
export const settingsThemeHref = (group: SettingsGroupKey): string =>
  `/admin/settings?theme=${group}`;
