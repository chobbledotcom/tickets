import {
  type AdminFeatureKey,
  parseEnabledFeatures,
  setFeatureEnabled,
} from "#shared/admin/features.ts";
import { ensureAdminSurface } from "#shared/admin-surface/context.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import { signCsrfToken } from "#shared/csrf.ts";
import type { SiteMode } from "#shared/read-only-mode.ts";
import { setupTestEncryptionKey } from "#test-utils/env.ts";
import type { AdminLevel, LabeledLink } from "#types";

export type TestAdminSurfaceOptions = {
  builder?: boolean;
  enabled?: readonly AdminFeatureKey[];
  mode?: SiteMode;
  settingsNagItems?: readonly LabeledLink[];
};

/** An admin surface context for direct render and scope tests. */
export const testAdminSurface = (
  adminLevel: AdminLevel,
  options: TestAdminSurfaceOptions = {},
): AdminSurfaceContext => ({
  adminLevel,
  builder: options.builder ?? false,
  domains: false,
  enabledFeatures: (options.enabled ?? []).reduce(
    (features, key) => setFeatureEnabled(features, key, true),
    parseEnabledFeatures(""),
  ),
  mode: options.mode ?? "normal",
  ...(options.settingsNagItems !== undefined
    ? { settingsNagItems: options.settingsNagItems }
    : {}),
  storage: false,
  support: false,
});

/** Run `fn` inside a live owner admin surface scope. */
export const withOwnerRole = <T>(fn: () => T): T =>
  ensureAdminSurface("owner", fn);

/** Run `fn` inside a live admin surface scope for the given role. */
export const withAdminRole = <T>(adminLevel: AdminLevel, fn: () => T): T =>
  ensureAdminSurface(adminLevel, fn);

/** Prime the test encryption key and sign a CSRF token — the setup every
 *  admin page template test needs before it renders a page. Pass this to
 *  `beforeAll` from each test file's own suite; a shared helper must not
 *  register the hook itself (`scripts/test-groups.ts` rejects that). */
export const setupAdminPageTest = async (): Promise<void> => {
  setupTestEncryptionKey();
  await signCsrfToken();
};
