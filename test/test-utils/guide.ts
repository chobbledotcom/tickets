import { expect } from "@std/expect";
import {
  type AdminFeatureKey,
  parseEnabledFeatures,
  setFeatureEnabled,
} from "#shared/admin-features.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import { cachedAdminPage } from "#test-utils/assertions/html.ts";
import { withEnv } from "#test-utils/env.ts";
import type { AdminLevel } from "#types";

/**
 * The guide page as the owner sees it by default.
 *
 * The guide's default rendering is identical in every test (static help
 * content from the standard fixture), so it is rendered once and shared by
 * every test file that imports this module. Only tests that alter host config,
 * settings, or env fetch their own copy (e.g. via `assertAdminHtml`) so they
 * never read the stale snapshot.
 *
 * The cached render is pinned to CAN_BUILD_SITES unset, so the snapshot never
 * depends on whatever the ambient overlay happens to carry when it is first
 * fetched. The env pin must cover the whole first render, so the cached page
 * is awaited before the `using` scope disposes.
 */
const cachedGuide = cachedAdminPage("/admin/guide");

/** The guide page as the owner sees it, asserting every expected text in it. */
export const expectGuidePage = async (
  ...expected: Parameters<typeof cachedGuide>
): Promise<string> => {
  using _env = withEnv({ CAN_BUILD_SITES: undefined });
  return await cachedGuide(...expected);
};

/** The HTML of the guide's "What settings are available?" answer. */
export const availableSettingsHtml = (html: string): string => {
  const start = html.indexOf("<summary>What settings are available?</summary>");
  expect(start).not.toBe(-1);
  const end = html.indexOf("</details>", start);
  expect(end).not.toBe(-1);
  return html.slice(start, end);
};

/** An admin surface context for guide tests with optional features and builder. */
export const guideSurface = (
  adminLevel: AdminLevel,
  enabled: readonly AdminFeatureKey[],
  builder = false,
): AdminSurfaceContext => ({
  adminLevel,
  builder,
  domains: false,
  enabledFeatures: enabled.reduce(
    (features, key) => setFeatureEnabled(features, key, true),
    parseEnabledFeatures(""),
  ),
  mode: "normal",
  storage: false,
  support: false,
});
