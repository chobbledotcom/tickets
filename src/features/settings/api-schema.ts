// effects: pure
/**
 * Admin JSON API schemas and resource declaration for site settings.
 */

import * as v from "valibot";
import { readWriteCustomRoutes } from "#shared/admin-api-table-row.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import { choiceValues } from "#shared/settings/values.ts";

const ThemeSchema = v.picklist(
  choiceValues(CONFIG_KEYS.THEME),
  "theme must be light or dark",
);

const AppearanceSettingsSchema = v.object({
  custom_css: v.string(),
  custom_css_bunny_fonts: v.boolean(),
  site_footer: v.string(),
  theme: ThemeSchema,
  underline_links: v.boolean(),
});

const AppearanceSettingsResponseSchema = v.object({
  appearance: AppearanceSettingsSchema,
});

const UpdateAppearanceSettingsBodySchema = v.strictObject({
  custom_css: v.optional(v.string("custom_css must be a string")),
  site_footer: v.optional(v.string("site_footer must be a string")),
  theme: v.optional(ThemeSchema),
  underline_links: v.optional(v.boolean("underline_links must be a boolean")),
});

const appearanceRoutes = readWriteCustomRoutes(
  "appearance",
  AppearanceSettingsResponseSchema,
  UpdateAppearanceSettingsBodySchema,
);

/** Settings resource entry in the admin API table. */
export const settingsApiResource = {
  custom: {
    appearance: appearanceRoutes.get,
    updateAppearance: appearanceRoutes.put,
  },
  label: "Settings",
  listSchema: AppearanceSettingsResponseSchema,
  path: "settings",
  serves: {},
  singleSchema: AppearanceSettingsResponseSchema,
} as const;
