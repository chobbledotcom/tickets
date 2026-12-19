// effects: pure
/**
 * Live snapshot and checks for every site feature and host capability.
 * One module combines DB-toggled admin features with deployment config so
 * route gates, navigation, settings, entity pages, and field access all read
 * the same state.
 */

import { snap } from "#db/settings/snapshot.ts";
import { isSupportEnabled } from "#shared/admin-email.ts";
import {
  parseEnabledFeatures,
  type SiteFeatures,
} from "#shared/admin-features.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { adminDestinationAllowed } from "#shared/admin-surface.ts";
import { isBuilderEnabled, isDomainsEnabled } from "#shared/config.ts";
import { isReadOnly, isUpdateInProgress } from "#shared/read-only-mode.ts";
import { memoizeLast } from "#shared/remembered.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import { isStorageEnabled } from "#shared/storage/config.ts";
import type { AdminLevel } from "#types";

const parsedEnabledFeatures = memoizeLast(parseEnabledFeatures);

/** Live snapshot of DB-toggled admin features and deployment capabilities. */
export const siteFeatures = (): SiteFeatures => ({
  ...parsedEnabledFeatures(snap(CONFIG_KEYS.ENABLED_FEATURES)),
  builder: isBuilderEnabled(),
  domains: isDomainsEnabled(),
  storage: isStorageEnabled(),
  support: isSupportEnabled(),
});

/** Live admin surface context for navigation, settings, and page actions. */
export const adminSurfaceContext = (
  adminLevel: AdminLevel,
): AdminSurfaceContext => ({
  adminLevel,
  features: siteFeatures(),
  isReadOnly: isReadOnly(),
  isUpdating: isUpdateInProgress(),
});

/** Whether a viewer at `adminLevel` can currently reach one admin destination. */
export const isDestinationAllowed = (
  id: AdminDestinationId,
  adminLevel: AdminLevel,
): boolean => adminDestinationAllowed(id, adminSurfaceContext(adminLevel));
