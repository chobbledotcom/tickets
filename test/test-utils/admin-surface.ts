import {
  parseEnabledFeatures,
  type SiteFeature,
  type SiteFeatures,
} from "#shared/admin-features.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import type { AdminLevel } from "#types";

export const withFeatures = (...on: readonly SiteFeature[]): SiteFeatures => ({
  ...parseEnabledFeatures(""),
  builder: false,
  domains: false,
  storage: false,
  support: false,
  ...Object.fromEntries(on.map((key) => [key, true])),
});

export const surfaceCtx = (
  adminLevel: AdminLevel,
  isReadOnly: boolean,
  ...on: readonly SiteFeature[]
): AdminSurfaceContext => ({
  adminLevel,
  features: withFeatures(...on),
  isReadOnly,
});
