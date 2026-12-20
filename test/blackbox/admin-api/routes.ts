/** Probe facts about the routes in the admin API catalogue. */

import { apiRoutesByKey } from "#shared/records/api-routes.ts";

const MISSING_ID = "999999";

export const declaredRoutes = Array.from(
  apiRoutesByKey().values(),
  (route) => ({
    ...route,
    record: route.pattern.includes("/:"),
    write: route.method !== "GET",
  }),
);

export type DeclaredRoute = (typeof declaredRoutes)[number];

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
