/**
 * The feature gate of one admin API resource. A resource that belongs to a
 * feature answers the same refusal on every route while that feature is off.
 */

import { mapEntries } from "@std/collections/map-entries";
import { settingsRead } from "#db/settings/read.ts";
import { apiErrorResponse } from "#features/api/cors.ts";
import type { RouteHandlerFn } from "#features/http/router.ts";
import { t } from "#i18n";
import type {
  AdminApiCustomRoute,
  AdminApiResource,
} from "#shared/admin-api/resources.ts";
import {
  ADMIN_FEATURES_BY_KEY,
  type AdminFeatureKey,
} from "#shared/admin-features.ts";

/** The name of one feature as a sentence holds it. */
const featureName = (key: AdminFeatureKey): string =>
  t(ADMIN_FEATURES_BY_KEY[key].labelKey).toLowerCase();

/** The refusal sentence for a request that needs a feature while it is off. */
export const featureOffMessage = (key: AdminFeatureKey): string =>
  t("features.api_disabled", { feature: featureName(key) });

/** The refusal for a request that needs a feature while it is off. */
export const featureOffResponse = (key: AdminFeatureKey): Response =>
  apiErrorResponse(featureOffMessage(key), 403);

/** Gate every route in `routes` on `feature`, calling `refusalFor(route)` while off. */
export const gateRoutesByFeature = (
  feature: AdminFeatureKey,
  routes: Record<string, RouteHandlerFn>,
  refusalFor: (
    route: string,
  ) => (request: Request) => Response | Promise<Response>,
): Record<string, RouteHandlerFn> =>
  Object.fromEntries(
    Object.entries(routes).map(([route, handler]) => {
      const refuse = refusalFor(route);
      const guarded: RouteHandlerFn = (request, params) =>
        settingsRead.features[feature]
          ? handler(request, params)
          : refuse(request);
      return [route, guarded];
    }),
  );

/** The routes of one resource, each one refused while the feature of the
 *  resource is off. A resource of no feature keeps its routes as they are. */
export const gatedByFeature = (
  entry: AdminApiResource,
  routes: Record<string, RouteHandlerFn>,
): Record<string, RouteHandlerFn> => {
  const feature = entry.feature;
  if (feature === undefined) return routes;
  const refuse = () => featureOffResponse(feature);
  return gateRoutesByFeature(feature, routes, () => refuse);
};

/** Build the feature-gated route map for one resource with custom routes. */
export const customResourceRoutes = <
  Custom extends Record<string, AdminApiCustomRoute>,
>(
  entry: AdminApiResource & { readonly custom: Custom },
  handlers: Record<keyof Custom, RouteHandlerFn>,
): Record<string, RouteHandlerFn> =>
  gatedByFeature(
    entry,
    mapEntries(entry.custom, ([key, route]) => [
      `${route.method} /api/admin/${entry.path}/${route.subpath}`,
      handlers[key as keyof Custom],
    ]),
  );
