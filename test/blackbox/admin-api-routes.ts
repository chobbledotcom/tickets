/**
 * The routes the admin JSON API resource table declares, as a black-box test
 * reads them. A test that walks every route imports this, so a new resource
 * is asked as soon as it is declared.
 */

import {
  ADMIN_API_RESOURCES,
  type AdminApiCustomRoute,
  type AdminApiResource,
  adminApiCustomRouteTakesId,
  adminApiIdParam,
  adminApiServes,
} from "#shared/admin-api-resources.ts";

export type JsonMethod = "DELETE" | "GET" | "POST" | "PUT";

/** One route the resource table declares. */
export interface DeclaredRoute {
  entry: AdminApiResource;
  method: JsonMethod;
  pattern: string;
  /** The pattern names a record, so a missing id must answer 404. */
  record: boolean;
  /** The method carries a JSON body, so a bad body must answer 400. */
  write: boolean;
}

const MISSING_ID = "999999";

/** Every resource with its table entry. */
const RESOURCE_ENTRIES = Object.entries(ADMIN_API_RESOURCES) as [
  string,
  AdminApiResource,
][];

/** The routes of every resource, with the custom routes in place of the
 *  standard route at the same method and path. */
export const declaredRoutes = RESOURCE_ENTRIES.flatMap(([, entry]) => {
  const base = `/api/admin/${entry.path}`;
  const idParam = adminApiIdParam(entry.label);
  const one = `${base}/:${idParam}`;
  const routes: DeclaredRoute[] = [];
  const add = (
    method: JsonMethod,
    pattern: string,
    record: boolean,
    write: boolean,
  ): void => {
    routes.push({ entry, method, pattern, record, write });
  };
  if (adminApiServes(entry, "list")) add("GET", base, false, false);
  if (adminApiServes(entry, "get")) add("GET", one, true, false);
  if (adminApiServes(entry, "create")) add("POST", base, false, true);
  if (adminApiServes(entry, "update")) add("PUT", one, true, true);
  if (adminApiServes(entry, "delete")) add("DELETE", one, true, true);
  for (const child of Object.values(entry.children ?? {})) {
    const parent = `${base}/:${idParam}/${child.path}`;
    add("POST", parent, true, true);
    add("PUT", `${parent}/:${child.idParam}`, true, true);
    add("DELETE", `${parent}/:${child.idParam}`, true, true);
  }
  for (const custom of Object.values(
    entry.custom ?? {},
  ) as AdminApiCustomRoute[]) {
    add(
      custom.method,
      `${base}/${custom.subpath}`,
      adminApiCustomRouteTakesId(entry, custom),
      custom.method !== "GET",
    );
  }
  const seen = new Set<string>();
  return routes.filter(({ method, pattern }) => {
    const key = `${method} ${pattern}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
});

/** The path a record route serves with an id no record holds. */
export const missingPath = (route: DeclaredRoute): string =>
  route.pattern.replaceAll(/:\w+/g, MISSING_ID);

/** The body a write route accepts before it looks its record up. */
export const bodyFor = (route: DeclaredRoute): unknown =>
  route.method === "DELETE" ? { confirm_identifier: "missing" } : {};
