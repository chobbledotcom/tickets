// effects: pure
/**
 * The themes that group the settings pages and their menu, in reading order.
 * One list gives the menu, the pages, and the headings the same words.
 */

/* jscpd:ignore-start -- static data, not code */
const SETTINGS_GROUP_LABELS = {
  address: "nav.settings_group.address",
  admin: "nav.settings_group.admin",
  bookings: "nav.settings_group.bookings",
  care: "nav.settings_group.care",
  look: "nav.settings_group.look",
  messages: "nav.settings_group.messages",
  money: "nav.settings_group.money",
  offerings: "nav.settings_group.offerings",
} as const;
/* jscpd:ignore-end */

export type SettingsGroupKey = keyof typeof SETTINGS_GROUP_LABELS;

export const SETTINGS_GROUPS = (
  Object.keys(SETTINGS_GROUP_LABELS) as SettingsGroupKey[]
).map((key) => ({ key, labelKey: SETTINGS_GROUP_LABELS[key] }));

/** A menu label that differs from the theme page's own label. */
const MENU_LABEL_KEY_BY_GROUP: Partial<Record<SettingsGroupKey, string>> = {
  offerings: "nav.settings_group.offerings_menu",
};

/** The catalog key for one group's label. */
export const settingsGroupLabelKey = (group: SettingsGroupKey): string =>
  SETTINGS_GROUP_LABELS[group];

/** The catalog key for one group's menu link. */
export const settingsGroupMenuLabelKey = (group: SettingsGroupKey): string =>
  MENU_LABEL_KEY_BY_GROUP[group] ?? settingsGroupLabelKey(group);

/** The page that holds one theme's settings. */
export const settingsThemeHref = (group: SettingsGroupKey): string =>
  `/admin/settings?theme=${group}`;
