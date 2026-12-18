/**
 * Live snapshot and checks for every site feature and host capability.
 * One module combines DB-toggled admin features with deployment config so
 * route gates, navigation, settings, entity pages, and field access all read
 * the same state.
 */

import { snap } from "#db/settings/snapshot.ts";
import { isSupportEnabled } from "#shared/admin-email.ts";
import {
  hasRequiredFeatures,
  parseEnabledFeatures,
  type SiteFeature,
  type SiteFeatures,
} from "#shared/admin-features.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { adminDestinationAllowed } from "#shared/admin-surface.ts";
import { isBuilderEnabled, isDomainsEnabled } from "#shared/config.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { memoizeLast } from "#shared/remembered.ts";
import { requestSlot, storeSlot } from "#shared/request-context.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import { isStorageEnabled } from "#shared/storage/config.ts";
import type { AdminLevel } from "#types";

const resolveSiteFeatures = (stored: string): SiteFeatures => ({
  ...parseEnabledFeatures(stored),
  builder: isBuilderEnabled(),
  domains: isDomainsEnabled(),
  storage: isStorageEnabled(),
  support: isSupportEnabled(),
});

const featureSlot = storeSlot("siteFeatures", () =>
  memoizeLast(resolveSiteFeatures),
);

/** Reuse the snapshot until a write changes a switch or the request ends. */
export const siteFeatures = (): SiteFeatures => {
  const resolve = requestSlot(featureSlot) ?? resolveSiteFeatures;
  return resolve(snap(CONFIG_KEYS.ENABLED_FEATURES));
};

/** Whether every required feature is currently enabled. */
export const areSiteFeaturesEnabled = (
  features: readonly SiteFeature[] | undefined,
): boolean =>
  features === undefined || hasRequiredFeatures(features, siteFeatures());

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
