// effects: pure
/**
 * Request- and render-scoped admin surface context.
 *
 * Auth boundaries and standalone admin page shells enter a scope once.
 * Components beneath them read the active surface instead of a `surface`
 * prop on intermediate templates and loaders.
 */

import { settingsRead } from "#db/settings/read.ts";
import { isSupportEnabled } from "#shared/admin/email.ts";
import { isBuilderEnabled, isDomainsEnabled } from "#shared/config.ts";
import { siteMode } from "#shared/read-only-mode.ts";
import { createScopedValue, type ScopedValue } from "#shared/request/scoped.ts";
import { isStorageEnabled } from "#shared/storage/config.ts";
import type { AdminLevel, LabeledLink } from "#types";
import type { AdminSurfaceContext } from "./definitions.ts";
import type { AdminDestinationId } from "./ids.ts";
import { adminDestinationAllowed } from "./index.ts";

const adminSurfaceScope = createScopedValue<AdminSurfaceContext | null>(
  () => null,
);

/** Evaluate all feature flags once to build the pure context for schema
 * folds and UI templates. */
const adminSurfaceFor = (
  adminLevel: AdminLevel,
  settingsNagItems?: readonly LabeledLink[],
): AdminSurfaceContext => ({
  adminLevel,
  builder: isBuilderEnabled(),
  domains: isDomainsEnabled(),
  enabledFeatures: settingsRead.features,
  mode: siteMode(),
  ...(settingsNagItems !== undefined ? { settingsNagItems } : {}),
  storage: isStorageEnabled(),
  support: isSupportEnabled(),
});

/** Run `fn` with `surface` bound to the current async scope. */
export const withAdminSurface: ScopedValue<AdminSurfaceContext>["run"] = (
  surface,
  fn,
) => adminSurfaceScope.run(surface, fn);

/** The active admin surface context, or null outside any scope. */
export const currentAdminSurfaceOrNull = (): AdminSurfaceContext | null =>
  adminSurfaceScope.read();

/** The active admin surface context. Throws outside an active scope. */
export const currentAdminSurface = (): AdminSurfaceContext => {
  const surface = adminSurfaceScope.read();
  if (surface === null) {
    throw new Error("Admin surface context is not active");
  }
  return surface;
};

/** Reuse an active scope for `adminLevel`, or open a fresh one for `fn`. */
export const ensureAdminSurface = <T>(
  adminLevel: AdminLevel,
  fn: () => T,
  settingsNagItems?: readonly LabeledLink[],
): T => {
  const active = adminSurfaceScope.read();
  return active !== null &&
    active.adminLevel === adminLevel &&
    (settingsNagItems === undefined ||
      active.settingsNagItems === settingsNagItems)
    ? fn()
    : withAdminSurface(adminSurfaceFor(adminLevel, settingsNagItems), fn);
};

/** Whether the active admin surface can access `id` with `method`. */
export const currentSurfaceAllows = (
  id: AdminDestinationId,
  method: "GET" | "POST" = "GET",
): boolean => {
  const { adminLevel, mode } = currentAdminSurface();
  return adminDestinationAllowed(id, adminLevel, mode, method);
};
