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
  const standard: DeclaredRoute[] = [
    ...(adminApiServes(entry, "list")
      ? [
          {
            entry,
            method: "GET" as const,
            pattern: base,
            record: false,
            write: false,
          },
        ]
      : []),
    ...(adminApiServes(entry, "get")
      ? [
          {
            entry,
            method: "GET" as const,
            pattern: one,
            record: true,
            write: false,
          },
        ]
      : []),
    ...(adminApiServes(entry, "create")
      ? [
          {
            entry,
            method: "POST" as const,
            pattern: base,
            record: false,
            write: true,
          },
        ]
      : []),
    ...(adminApiServes(entry, "update")
      ? [
          {
            entry,
            method: "PUT" as const,
            pattern: one,
            record: true,
            write: true,
          },
        ]
      : []),
    ...(adminApiServes(entry, "delete")
      ? [
          {
            entry,
            method: "DELETE" as const,
            pattern: one,
            record: true,
            write: true,
          },
        ]
      : []),
  ];
  const childRoutes = Object.values(entry.children ?? {}).flatMap((child) => {
    const parent = `${base}/:${idParam}/${child.path}`;
    return [
      {
        entry,
        method: "POST" as const,
        pattern: parent,
        record: true,
        write: true,
      },
      {
        entry,
        method: "PUT" as const,
        pattern: `${parent}/:${child.idParam}`,
        record: true,
        write: true,
      },
      {
        entry,
        method: "DELETE" as const,
        pattern: `${parent}/:${child.idParam}`,
        record: true,
        write: true,
      },
    ];
  });
  const customRoutes = (
    Object.values(entry.custom ?? {}) as AdminApiCustomRoute[]
  ).map((custom) => ({
    entry,
    method: custom.method,
    pattern: `${base}/${custom.subpath}`,
    record: adminApiCustomRouteTakesId(entry, custom),
    write: custom.method !== "GET",
  }));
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
export const bodyFor = (route: DeclaredRoute): unknown =>
  route.method === "DELETE" ? { confirm_identifier: "missing" } : {};
