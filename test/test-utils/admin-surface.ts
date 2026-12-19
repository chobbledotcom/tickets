import {
  HOST_CAPABILITY_KEYS,
  parseEnabledFeatures,
  type SiteFeature,
  type SiteFeatures,
} from "#shared/admin-features.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import type { AdminLevel } from "#types";

export const withFeatures = (...on: readonly SiteFeature[]): SiteFeatures =>
  ({
    ...parseEnabledFeatures(""),
    ...Object.fromEntries(HOST_CAPABILITY_KEYS.map((key) => [key, false])),
    ...Object.fromEntries(on.map((key) => [key, true])),
  }) as SiteFeatures;

export const surfaceCtx = (
  adminLevel: AdminLevel,
  isReadOnly: boolean,
  ...on: readonly SiteFeature[]
): AdminSurfaceContext => ({
  adminLevel,
  features: withFeatures(...on),
  isReadOnly,
});
