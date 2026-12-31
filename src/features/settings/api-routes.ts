/**
 * Admin JSON API routes for owner-only appearance settings:
 * GET and PUT /api/admin/settings/appearance.
 */

import * as v from "valibot";
import { logActivity } from "#db/activity-log.ts";
import { settingsRead } from "#db/settings/read.ts";
import { settings } from "#db/settings.ts";
import { apiErrorResponse } from "#features/api/cors.ts";
import { withAuth } from "#features/auth/index.ts";
import { jsonResponse } from "#features/http/response.ts";
import type { RouteHandlerFn } from "#features/http/router.ts";
import { compact } from "#fp";
import { ADMIN_API_RESOURCES } from "#shared/admin-api/resources.ts";
import { type CappedText, withinCaps } from "#shared/forms/text-cap.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { markdownSource } from "#shared/markdown/source.ts";
import { parseApiBody } from "#shared/rest/crud-parsers.ts";
import { recordJsonPolicy } from "#shared/rest/record-api.ts";
import { customResourceRoutes } from "#shared/rest/resource-feature.ts";
import type { Result } from "#shared/result.ts";
import type { Theme } from "#types";

const SETTINGS_RESOURCE = ADMIN_API_RESOURCES.settings;
const SETTINGS_CUSTOM = SETTINGS_RESOURCE.custom;
const APPEARANCE_POLICY = recordJsonPolicy("settingsAppearance");

type AppearanceResponse = v.InferOutput<
  typeof SETTINGS_CUSTOM.appearance.responseSchema
>;

type AppearanceUpdate = {
  customCss: string | undefined;
  siteFooter: string | undefined;
  theme: Theme | undefined;
  underlineLinks: boolean | undefined;
};

const appearancePayload = (): AppearanceResponse =>
  v.parse(SETTINGS_CUSTOM.appearance.responseSchema, {
    appearance: {
      custom_css: settingsRead.customCss,
      custom_css_bunny_fonts: settingsRead.customCssBunnyFonts,
      site_footer: settingsRead.siteFooter,
      theme: settingsRead.theme,
      underline_links: settingsRead.underlineLinks,
    },
  });

const optionalCap = (
  label: string,
  text: string | undefined,
): CappedText | null =>
  text === undefined ? null : { label, max: MAX_TEXTAREA_LENGTH, text };

const parseAppearanceUpdate = (
  body: Record<string, unknown>,
): Result<AppearanceUpdate> => {
  const parsed = parseApiBody(
    SETTINGS_CUSTOM.updateAppearance.bodySchema,
    body,
  );
  if (!parsed.ok) return parsed;
  const {
    custom_css: rawCustomCss,
    site_footer: rawSiteFooter,
    theme,
    underline_links: underlineLinks,
  } = parsed.value;
  const customCss = rawCustomCss?.trim();
  const siteFooter =
    rawSiteFooter === undefined ? undefined : markdownSource(rawSiteFooter);
  return withinCaps(
    compact([
      optionalCap("custom_css", customCss),
      optionalCap("site_footer", siteFooter),
    ]),
    { customCss, siteFooter, theme, underlineLinks },
  );
};

const hasAppearanceChange = (update: AppearanceUpdate): boolean =>
  Object.values(update).some((value) => value !== undefined);

const saveAppearanceUpdate = async (
  update: AppearanceUpdate,
): Promise<void> => {
  if (!hasAppearanceChange(update)) return;
  if (update.theme !== undefined) await settings.update.theme(update.theme);
  if (update.underlineLinks !== undefined) {
    await settings.update.underlineLinks(update.underlineLinks);
  }
  for (const key of ["customCss", "siteFooter"] as const) {
    const value = update[key];
    if (value !== undefined) await settings.update[key](value);
  }
  await logActivity("Appearance settings updated");
};

const handleAppearanceGet: RouteHandlerFn = (request) =>
  withAuth(request, APPEARANCE_POLICY, () =>
    Promise.resolve(jsonResponse(appearancePayload())),
  );

const handleAppearancePut: RouteHandlerFn = (request) =>
  withAuth(request, APPEARANCE_POLICY, async (_session, body) => {
    const parsed = parseAppearanceUpdate(body);
    if (!parsed.ok) return apiErrorResponse(parsed.error);
    await saveAppearanceUpdate(parsed.value);
    return jsonResponse(appearancePayload());
  });

/** Owner-only admin JSON API routes under /api/admin/settings/*. */
export const apiHandlers = customResourceRoutes(SETTINGS_RESOURCE, {
  appearance: handleAppearanceGet,
  updateAppearance: handleAppearancePut,
});
