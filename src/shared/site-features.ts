/**
 * Live snapshot and checks for every site feature and host capability.
 * One module combines DB-toggled admin features with deployment config so
 * route gates, navigation, settings, entity pages, and field access all read
 * the same state.
 */

import { settingsRead } from "#db/settings/read.ts";
import { isSupportEnabled } from "#shared/admin-email.ts";
import type { SiteFeature, SiteFeatures } from "#shared/admin-features.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { adminDestinationAllowed } from "#shared/admin-surface.ts";
import { isBuilderEnabled, isDomainsEnabled } from "#shared/config.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { isStorageEnabled } from "#shared/storage/config.ts";
import type { AdminLevel } from "#types";

/** Snapshot of every admin feature and host capability on this site now. */
export const siteFeatures = (): SiteFeatures => ({
  ...settingsRead.features,
  builder: isBuilderEnabled(),
  domains: isDomainsEnabled(),
  storage: isStorageEnabled(),
  support: isSupportEnabled(),
});

/** Whether every required feature is currently enabled. */
export const areSiteFeaturesEnabled = (
  features: readonly SiteFeature[] | undefined,
): boolean => {
  if (features === undefined) return true;
  const active = siteFeatures();
  return features.every((feature) => active[feature]);
};

/** Live admin surface context for navigation, settings, and page actions. */
export const adminSurfaceContext = (
  adminLevel: AdminLevel,
): AdminSurfaceContext => ({
  adminLevel,
  features: siteFeatures(),
  isReadOnly: isReadOnly(),
});

/** Whether a viewer at `adminLevel` can currently reach one admin destination. */
export const isDestinationAllowed = (
  id: AdminDestinationId,
  adminLevel: AdminLevel,
): boolean => adminDestinationAllowed(id, adminSurfaceContext(adminLevel));
