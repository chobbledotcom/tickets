/**
 * The routes the admin JSON API resource table declares, as a black-box test
 * reads them. A test that walks every route imports this, so a new resource
 * is asked as soon as it is declared.
 */

import {
  ADMIN_API_RESOURCES,
  type AdminApiCustomRoute,
  type AdminApiResource,
  type AdminApiServes,
  adminApiCustomRouteFeature,
  adminApiCustomRouteTakesId,
  adminApiIdParam,
  adminApiServes,
} from "#shared/admin-api-resources.ts";
import type { AdminFeatureKey } from "#shared/admin-features.ts";

export type JsonMethod = "DELETE" | "GET" | "POST" | "PUT";

/** One route the resource table declares. */
export interface DeclaredRoute {
  entry: AdminApiResource;
  /** The feature gate that governs this route (`undefined` when always open). */
  feature: AdminFeatureKey | undefined;
  method: JsonMethod;
  pattern: string;
  /** The pattern names a record, so a missing id must answer 404. */
  record: boolean;
  /** The method carries a JSON body, so a bad body must answer 400. */
  write: boolean;
}

const MISSING_ID = "999999";

/** One standard route: the verb it serves, the method it answers, where its
 *  path comes from, and its record and body facts. */
type StandardRoute = [
  verb: keyof AdminApiServes,
  method: JsonMethod,
  at: (base: string, one: string) => string,
  record: boolean,
  write: boolean,
];

/** The five standard routes, in declaration order. */
const STANDARD_ROUTES: readonly StandardRoute[] = [
  ["list", "GET", (base) => base, false, false],
  ["get", "GET", (_base, one) => one, true, false],
  ["create", "POST", (base) => base, false, true],
  ["update", "PUT", (_base, one) => one, true, true],
  ["delete", "DELETE", (_base, one) => one, true, true],
];

/** Every resource with its table entry. */
const RESOURCE_ENTRIES = Object.entries(ADMIN_API_RESOURCES) as [
  string,
  AdminApiResource,
][];

/** The routes of every resource, with the custom routes in place of the
 *  standard route at the same method and path. */
export const declaredRoutes = RESOURCE_ENTRIES.flatMap(([, entry]) => {
  const base = `/api/admin/${entry.path}`;
  const idParam = adminApiIdParam(entry.label, entry.idParam);
  const one = `${base}/:${idParam}`;
  const routeOf = (
    method: JsonMethod,
    pattern: string,
    record: boolean,
    write: boolean,
    feature: AdminFeatureKey | undefined,
  ): DeclaredRoute => ({ entry, feature, method, pattern, record, write });
  const standard = STANDARD_ROUTES.filter(([verb]) =>
    adminApiServes(entry, verb),
  ).map(([, method, at, record, write]) =>
    routeOf(method, at(base, one), record, write, entry.feature),
  );
  const childRoutes = Object.values(entry.children ?? {}).flatMap((child) => {
    const parent = `${base}/:${idParam}/${child.path}`;
    return [
      routeOf("POST", parent, true, true, entry.feature),
      routeOf("PUT", `${parent}/:${child.idParam}`, true, true, entry.feature),
      routeOf(
        "DELETE",
        `${parent}/:${child.idParam}`,
        true,
        true,
        entry.feature,
      ),
    ];
  });
  const customRoutes = (
    Object.values(entry.custom ?? {}) as AdminApiCustomRoute[]
  ).map((custom) =>
    routeOf(
      custom.method,
      `${base}/${custom.subpath}`,
      adminApiCustomRouteTakesId(entry, custom),
      custom.method !== "GET",
      adminApiCustomRouteFeature(entry, custom),
    ),
  );
  const byKey = new Map(
    [...standard, ...childRoutes, ...customRoutes].map(
      (route) => [`${route.method} ${route.pattern}`, route] as const,
    ),
  );
  return [...byKey.values()];
});

/** The path a record route serves with an id no record holds. */
export const missingPath = (route: DeclaredRoute): string =>
  route.pattern.replaceAll(/:\w+/g, MISSING_ID);

/** The body a write route accepts before it looks its record up. */
export const bodyFor = (route: DeclaredRoute): unknown => {
  if (route.entry.path === "service-costs" && route.method === "PUT") {
    return { amount: 0, event_id: Number(MISSING_ID), revision: 1 };
  }
  return route.method === "DELETE" ? { confirm_identifier: "missing" } : {};
};
