// effects: pure
/**
 * Live snapshot and checks for every site feature and host capability.
 * One module combines DB-toggled admin features with deployment config so
 * route gates, navigation, settings, entity pages, and field access all read
 * the same state.
 */

import { settingsRead } from "#db/settings/read.ts";
import { isSupportEnabled } from "#shared/admin-email.ts";
import {
  HOST_CAPABILITY_KEYS,
  type HostCapability,
  type SiteFeatures,
} from "#shared/admin-features.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { adminDestinationAllowed } from "#shared/admin-surface.ts";
import { isBuilderEnabled, isDomainsEnabled } from "#shared/config.ts";
import { isReadOnly, isUpdateInProgress } from "#shared/read-only-mode.ts";
import { isStorageEnabled } from "#shared/storage/config.ts";
import type { AdminLevel } from "#types";

/** Runtime readers for deployment-configured host capabilities, kept separate
 *  from stored operator feature choices. */
const HOST_CAPABILITIES = {
  builder: isBuilderEnabled,
  domains: isDomainsEnabled,
  storage: isStorageEnabled,
  support: isSupportEnabled,
} as const satisfies Record<HostCapability, () => boolean>;

/** Live snapshot of DB-toggled admin features and deployment capabilities. */
export const siteFeatures = (): SiteFeatures => ({
  ...settingsRead.features,
  ...(Object.fromEntries(
    HOST_CAPABILITY_KEYS.map((key) => [key, HOST_CAPABILITIES[key]()]),
  ) as Record<HostCapability, boolean>),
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
