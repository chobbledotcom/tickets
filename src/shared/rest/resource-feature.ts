/**
 * Feature-off API refusal messages and declared API route table wiring.
 */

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
import { childPatterns, customPattern } from "#shared/records/api-routes.ts";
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
  Object.fromEntries(customEntries(entry, handlers));

/** Pair each declared entry with its corresponding required handler. */
const declaredWithHandlers = <Item, Handler>(
  records: Record<string, Item> | undefined,
  handlers: Record<string, Handler> | undefined,
  missingMessage: string,
): [Item, Handler][] =>
  Object.entries(records ?? {}).map(([key, item]) => [
    item,
    requireValue(handlers?.[key], missingMessage),
  ]);

const customEntries = (
  entry: AdminApiResource,
  handlers: Record<string, RouteHandlerFn> | undefined,
) =>
  declaredWithHandlers(
    entry.custom,
    handlers,
    `${entry.label} declares custom routes without customHandlers`,
  ).map(
    ([route, handler]) =>
      [`${route.method} ${customPattern(entry, route)}`, handler] as const,
  );

/** Build one declared child surface's three route entries. */
const childRouteEntries = (
  name: string,
  paramName: string,
  child: AdminApiChild,
  childApi: CrudChildHandlers,
): [string, RouteHandlerFn][] => {
  const { parent, row } = childPatterns(name, paramName, child);
  return [
    [`POST ${parent}`, childApi.create],
    [`PUT ${row}`, childApi.update],
    [`DELETE ${row}`, childApi.delete],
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
    ...customEntries(entry, customHandlers),
  ]);
