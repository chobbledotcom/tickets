/**
 * Lazy admin JSON API router.
 *
 * Each resource segment loads its own route table on first match so a cold
 * `/api/admin/<resource>` request only evaluates that resource's module.
 */

import { createRouter, type RouteHandlerFn } from "#features/http/router.ts";
import type { PathMethodRoute } from "#features/http/types.ts";
import { once } from "#fp";
import type { AdminApiResourceName } from "#shared/admin-api-resources.ts";

type ApiHandlerMap = Record<string, RouteHandlerFn>;
type ApiLoader = () => Promise<ApiHandlerMap>;

const apiModule = <M extends { apiHandlers: ApiHandlerMap }>(
  load: () => Promise<M>,
): ApiLoader => once(async () => (await load()).apiHandlers);

const loadServicingApi = apiModule(
  () => import("#features/servicing/api-routes.ts"),
);
const loadStockApi = apiModule(() => import("#features/stock/api-routes.ts"));

// Import specifiers stay literal so esbuild can bundle every target.
/* jscpd:ignore-start -- static admin API loader registry, not code */
export const ADMIN_API_LOADERS: Record<AdminApiResourceName, ApiLoader> = {
  "attendee-statuses": apiModule(
    () => import("#features/statuses/api-routes.ts"),
  ),
  attendees: apiModule(() => import("#features/attendees/api-routes.ts")),
  attributes: apiModule(() => import("#features/attributes/api-routes.ts")),
  categories: apiModule(() => import("#features/categories/api-routes.ts")),
  "external-sources": apiModule(
    () => import("#features/external-sources/api-routes.ts"),
  ),
  groups: apiModule(() => import("#features/groups/api-routes.ts")),
  holidays: apiModule(() => import("#features/holidays/api-routes.ts")),
  images: apiModule(() => import("#features/images/api-routes.ts")),
  "item-links": apiModule(() => import("./api-item-links.ts")),
  listings: apiModule(() => import("#features/listings/api-routes.ts")),
  questions: apiModule(() => import("#features/questions/api-routes.ts")),
  redirects: apiModule(() => import("#features/redirects/api-routes.ts")),
  reviews: apiModule(() => import("#features/reviews/api-routes.ts")),
  "service-costs": loadServicingApi,
  "service-events": loadServicingApi,
  settings: apiModule(() => import("#features/settings/api-routes.ts")),
  "site-pages": apiModule(() => import("#features/site-pages/api-routes.ts")),
  "stock-holds": loadStockApi,
  "stock-items": loadStockApi,
  "stock-locations": loadStockApi,
  "stock-pools": loadStockApi,
  warehouse: loadStockApi,
};
/* jscpd:ignore-end */

const segmentRouters: Record<string, () => Promise<PathMethodRoute>> =
  Object.fromEntries(
    Object.entries(ADMIN_API_LOADERS).map(([segment, load]) => [
      segment,
      once(async () => createRouter(await load())),
    ]),
  );

const ADMIN_API_PREFIX = "/api/admin/";

const resourceSegmentOf = (path: string): string => {
  const rest = path.slice(ADMIN_API_PREFIX.length);
  const slash = rest.indexOf("/");
  return slash === -1 ? rest : rest.slice(0, slash);
};

/** Dispatch one `/api/admin/<resource>` request to its lazy resource router. */
export const routeAdminApi: PathMethodRoute = async (request, path, method) => {
  const segment = resourceSegmentOf(path);
  const load = Object.hasOwn(segmentRouters, segment)
    ? segmentRouters[segment]
    : undefined;
  return load ? (await load())(request, path, method) : null;
};
