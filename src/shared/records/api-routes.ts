// effects: pure
/** The routes that the JSON resource table serves, with their destinations. */

import { once } from "#fp";
import {
  ADMIN_API_RESOURCES,
  type AdminApiCustomRoute,
  type AdminApiResource,
  type AdminApiResourceName,
  adminApiIdParam,
  adminApiServes,
} from "#shared/admin-api-resources.ts";
import { STANDARD_ROUTES } from "#shared/admin-api-table-row.ts";
import { isAdminFeatureKey } from "#shared/admin-features.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { jsonAccessFor } from "#shared/rest/record-surface.ts";
import { apiSurface } from "./api-surfaces.ts";

type Method = AdminApiCustomRoute["method"];

export const standardRoutes = (entry: AdminApiResource, param: string) => {
  const base = `/api/admin/${entry.path}`;
  return STANDARD_ROUTES.filter(([verb]) => adminApiServes(entry, verb)).map(
    ([verb, method, one]) => ({
      method,
      pattern: one ? `${base}/:${param}` : base,
      verb,
    }),
  );
};

export const customPattern = (
  entry: AdminApiResource,
  route: AdminApiCustomRoute,
) => `/api/admin/${entry.path}/${route.subpath}`;

export const childPatterns = (
  name: string,
  param: string,
  child: { path: string; idParam: string },
) => {
  const parent = `/api/admin/${name}/:${param}/${child.path}`;
  return { parent, row: `${parent}/:${child.idParam}` };
};

const routesFor = (
  entry: AdminApiResource & { path: AdminApiResourceName },
) => {
  const { list, deleteDestination } = apiSurface(entry.path);
  const param = adminApiIdParam(entry.label, entry.idParam);
  const route = (
    method: Method,
    pattern: string,
    destination: AdminDestinationId,
  ) => {
    const { features } = jsonAccessFor(destination);
    return {
      entry,
      features: features?.filter(isAdminFeatureKey) ?? [],
      method,
      pattern,
    };
  };
  const standard = standardRoutes(entry, param).map(
    ({ method, pattern, verb }) =>
      route(method, pattern, verb === "delete" ? deleteDestination : list),
  );
  const children = Object.values(entry.children ?? {}).flatMap((child) => {
    const { parent, row } = childPatterns(entry.path, param, child);
    return [
      route("POST", parent, list),
      route("PUT", row, list),
      route("DELETE", row, list),
    ];
  });
  const custom = Object.values(entry.custom ?? {}).map((action) =>
    route(
      action.method,
      customPattern(entry, action),
      action.destination ?? list,
    ),
  );
  return [...standard, ...children, ...custom];
};

/** Only the docs need a lookup by HTTP method and path. */
export const apiRoutesByKey = once(() => {
  const routes = Object.values(ADMIN_API_RESOURCES).flatMap(routesFor);
  return new Map(
    routes.map((route) => [`${route.method} ${route.pattern}`, route]),
  );
});
