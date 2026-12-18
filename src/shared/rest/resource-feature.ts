/**
 * Feature-off API refusal messages and declared API route table wiring.
 */

import { mapEntries } from "@std/collections/map-entries";
import { t } from "#i18n";
import { apiErrorResponse } from "#routes/api/cors.ts";
import type { RouteHandlerFn } from "#routes/router.ts";
import type {
  AdminApiChild,
  AdminApiCustomRoute,
  AdminApiResource,
} from "#shared/admin-api-resources.ts";
import {
  ADMIN_FEATURES_BY_KEY,
  type AdminFeatureKey,
} from "#shared/admin-features.ts";
import { requireValue } from "#shared/required-value.ts";
import type {
  ChildHandlerSource,
  CrudChildHandlers,
  ParentRowResponder,
} from "#shared/rest/crud-api-types.ts";

/** The name of one feature as a sentence holds it. */
const featureName = (key: AdminFeatureKey): string =>
  t(ADMIN_FEATURES_BY_KEY[key].labelKey).toLowerCase();

/** The refusal sentence for a request that needs a feature while it is off. */
export const featureOffMessage = (key: AdminFeatureKey): string =>
  t("features.api_disabled", { feature: featureName(key) });

/** The refusal for a request that needs a feature while it is off. */
export const featureOffResponse = (key: AdminFeatureKey): Response =>
  apiErrorResponse(featureOffMessage(key), 403);

/** Build the route map for one resource with custom routes. */
export const customResourceRoutes = <
  Custom extends Record<string, AdminApiCustomRoute>,
>(
  entry: AdminApiResource & { readonly custom: Custom },
  handlers: Record<keyof Custom, RouteHandlerFn>,
): Record<string, RouteHandlerFn> =>
  mapEntries(entry.custom, ([key, route]) => [
    `${route.method} /api/admin/${entry.path}/${route.subpath}`,
    handlers[key as keyof Custom],
  ]);

/** Pair each declared entry with its corresponding required handler. */
const declaredWithHandlers = <Item, Handler>(
  records: Record<string, Item> | undefined,
  handlers: Record<string, Handler> | undefined,
  missingMessage: string,
): [Item, Handler][] =>
  Object.entries(records ?? {}).map(([key, item]) => [
    item,
    requireValue(handlers, missingMessage)[key] as Handler,
  ]);

/** Build one declared child surface's three route entries. */
const childRouteEntries = (
  name: string,
  paramName: string,
  child: AdminApiChild,
  childApi: CrudChildHandlers,
): [string, RouteHandlerFn][] => {
  const base = `/api/admin/${name}/:${paramName}/${child.path}`;
  return [
    [`POST ${base}`, childApi.create],
    [`PUT ${base}/:${child.idParam}`, childApi.update],
    [`DELETE ${base}/:${child.idParam}`, childApi.delete],
  ];
};

/** Build every declared child and custom route for one record API resource. */
export const declaredRecordRoutes = (
  entry: AdminApiResource,
  paramName: string,
  childHandlers: Record<string, ChildHandlerSource> | undefined,
  customHandlers: Record<string, RouteHandlerFn> | undefined,
  respondWithParent: ParentRowResponder,
): Record<string, RouteHandlerFn> =>
  Object.fromEntries([
    ...declaredWithHandlers(
      entry.children,
      childHandlers,
      `${entry.label} declares child routes without childHandlers`,
    ).flatMap(([child, source]) =>
      childRouteEntries(
        entry.path,
        paramName,
        child,
        typeof source === "function" ? source(respondWithParent) : source,
      ),
    ),
    ...declaredWithHandlers(
      entry.custom,
      customHandlers,
      `${entry.label} declares custom routes without customHandlers`,
    ).map(([custom, handler]): [string, RouteHandlerFn] => [
      `${custom.method} /api/admin/${entry.path}/${custom.subpath}`,
      handler,
    ]),
  ]);
