/**
 * Doc entries for owner-only site settings endpoints.
 */

import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { customRouteDoc, type EndpointDoc } from "./endpoint-doc.ts";

const SETTINGS_RESOURCE = ADMIN_API_RESOURCES.settings;
const settingsDoc = customRouteDoc(SETTINGS_RESOURCE.path);

const EXAMPLE_APPEARANCE_UPDATE = {
  custom_css:
    '@import url("https://fonts.bunny.net/css?family=fraunces:700");\nbody { font-family: Fraunces, serif; }',
  site_footer: "Doors open at 7.30pm.",
  theme: "light" as const,
  underline_links: true,
};

const EXAMPLE_APPEARANCE_RESPONSE = {
  appearance: {
    ...EXAMPLE_APPEARANCE_UPDATE,
    custom_css_bunny_fonts: true,
  },
};

/** All documented settings endpoints. */
export const settingsDocs = (): EndpointDoc[] => [
  settingsDoc(
    SETTINGS_RESOURCE.custom.appearance,
    "Read appearance settings (owner only)",
    EXAMPLE_APPEARANCE_RESPONSE,
  ),
  settingsDoc(
    SETTINGS_RESOURCE.custom.updateAppearance,
    "Update appearance settings (owner only, all fields optional). References to fonts.bunny.net in custom_css update the page CSP automatically",
    EXAMPLE_APPEARANCE_RESPONSE,
    EXAMPLE_APPEARANCE_UPDATE,
  ),
];
