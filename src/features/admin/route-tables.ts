// effects: pure
/**
 * Spreadable route-table factories for admin sections.
 *
 * A section's route table spreads these instead of hand-typing the standard
 * entries. A section with one bespoke step spreads the standard set and
 * restates just that key, for example a custom `:id/edit` POST.
 */

import type { EntityPage } from "#features/admin/entity-pages.ts";
import type { IdRouteHandler } from "#features/http/entity.ts";
import {
  defineRoutes,
  type RouteHandlerFn,
  type RouteTableFactory,
  type TypedRouteHandler,
} from "#features/http/router.ts";
import {
  ADMIN_SURFACE,
  type AdminDestinationId,
  type AdminPatternFor,
  adminDestination,
  adminDestinationAtOrNull,
  oneServedPath,
  type RecordAreaId,
  type RecordAreaPatterns,
  recordAreaPatterns,
} from "#shared/admin-surface/index.ts";
import type { RequestRoute } from "#shared/response-steps.ts";
import {
  type RouteParamNames,
  routePathPatternToRegex,
} from "#shared/route-pattern.ts";

/** The two GET routes every entity page owns: the declared detail path (its
 * default tab) and the `/:tab` variant beneath it. */
export type EntityTabRoutes<Pattern extends string> = {
  [K in `GET ${Pattern}` | `GET ${Pattern}/:tab`]: TypedRouteHandler<K>;
};

/** The id parameter a detail path ends with. It must keep the router's
 * numeric-param convention (`id` or `…Id`) so the page receives a number. */
const idParamOf = (pattern: string): string => {
  const marker = pattern.lastIndexOf("/:");
  const name = marker === -1 ? "" : pattern.slice(marker + 2);
  if (name.includes("/") || !(name === "id" || name.endsWith("Id"))) {
    throw new Error(`Entity detail path names no record: ${pattern}`);
  }
  return name;
};

/** Bind one named tab of an entity page under a route whose id param is `param`. */
export const entityTabHandler =
  <Param extends string, Id extends number | string>(
    page: Pick<EntityPage<never, Id>, "renderTab">,
    param: Param,
    tab: string,
  ) =>
  (request: Request, params: Record<Param, Id>): Promise<Response> =>
    page.renderTab(request, params[param], tab);

/** Bind an entity page's two GET routes under the path its destination
 * declares, ready to spread into the area's route table. */
export const entityTabRoutes = <Pattern extends string>(
  pattern: Pattern,
  page: Pick<EntityPage<never>, "renderTab">,
): EntityTabRoutes<Pattern> => {
  const name = idParamOf(pattern) as RouteParamNames<Pattern>;
  return {
    [`GET ${pattern}`]: entityTabHandler(page, name, ""),
    [`GET ${pattern}/:tab`]: (
      request: Request,
      params: Record<RouteParamNames<Pattern>, number> & { tab: string },
    ) => page.renderTab(request, params[name], params.tab),
  } as EntityTabRoutes<Pattern>;
};

/** The handler bundle a record's pages build. */
export interface CrudHandlers {
  createPost: RequestRoute;
  deleteGet: IdRouteHandler;
  deletePost: IdRouteHandler;
  editPost: IdRouteHandler;
  listGet: RequestRoute;
  newGet: RequestRoute;
}

/** The handlers a record's pages serve. A null handler is a route the pages
 * do not serve. */
export type ServedHandlers = {
  readonly [Key in keyof CrudHandlers]: CrudHandlers[Key] | null;
};

/** The paths a record's pages resolved. A null path is a page the record
 * does not have. */
export type PagePaths = {
  readonly deletePath: string;
  readonly editPath: string | null;
  readonly listPath: string;
  readonly newPath: string | null;
};

/** Route table entries, keyed by method and path. */
export type RouteTable = Record<string, RouteHandlerFn>;

/** One route a table can serve: its method, its path, and its handler. A
 * null path or handler is a route that is not served. */
export type ServedRoute = readonly [
  method: "DELETE" | "GET" | "POST",
  path: string | null,
  handler: RouteHandlerFn | null,
];

/** The table entry of one route, or none when it is not served. */
const servedRoute = ([method, path, handler]: ServedRoute): [
  string,
  RouteHandlerFn,
][] => {
  if (path === null || handler === null) return [];
  return [[`${method} ${path}`, handler]];
};

/** The table of every route that is served. */
export const servedRoutes = (routes: readonly ServedRoute[]): RouteTable =>
  Object.fromEntries(routes.flatMap(servedRoute));

/** The path, or null when the surface declares no route there. */
export const declaredPathOrNull = (path: string): string | null => {
  if (adminDestinationAtOrNull(path) === null) return null;
  return path;
};

/** Hand a record route the record id as `id`, whatever name its path gives
 * the parameter. */
const recordIdRoute = (
  path: string | null,
  handler: IdRouteHandler | null,
): RouteHandlerFn | null => {
  if (path === null || handler === null) return null;
  const name = idParamOf(path.slice(0, path.lastIndexOf("/")));
  // idParamOf keeps the router's numeric-param rule, so the value is a number.
  return (request, params) => handler(request, { id: params[name] as number });
};

/** Bind a record's page handlers under the paths its pages resolved, ready
 * to spread into the area's route table. */
export const pageRoutes = (
  paths: PagePaths,
  handlers: ServedHandlers,
): RouteTable =>
  servedRoutes([
    ["GET", paths.listPath, handlers.listGet],
    ["POST", paths.listPath, handlers.createPost],
    ["GET", paths.newPath, handlers.newGet],
    ["POST", paths.editPath, recordIdRoute(paths.editPath, handlers.editPost)],
    [
      "GET",
      paths.deletePath,
      recordIdRoute(paths.deletePath, handlers.deleteGet),
    ],
    [
      "POST",
      paths.deletePath,
      recordIdRoute(paths.deletePath, handlers.deletePost),
    ],
  ]);

/** Bind a record's page routes and its two entity tabs under the paths its
 *  area declares, ready to spread into the area's route table. */
export const recordRoutes = <Area extends RecordAreaId>(
  record: { readonly surface: Area },
  pages: RouteTable,
  page: Pick<EntityPage<never>, "renderTab">,
): RouteTable & EntityTabRoutes<RecordAreaPatterns<Area>["detail"]> => ({
  ...pages,
  ...entityTabRoutes(recordAreaPatterns(record.surface).detail, page),
});

/** The handlers one declared route serves, named by method. All methods on a
 *  pattern share the same path params, so one handler type covers all three. */
type MethodHandlers<Pattern extends string> = {
  readonly delete?: TypedRouteHandler<Pattern>;
  readonly get?: TypedRouteHandler<Pattern>;
  readonly post?: TypedRouteHandler<Pattern>;
};

/** Handlers named by the route they serve. Each route's path stays in the
 * surface declaration, so a table cannot bind a path the surface lacks. */
export type DestinationHandlers = {
  readonly [Id in AdminDestinationId]?: MethodHandlers<
    AdminPatternFor<Id> & string
  >;
};

/** The route table entries of one declared route: one for each method it
 * answers. */
const routesOfDestination = ([id, handlers]: [
  string,
  MethodHandlers<never>,
]): ServedRoute[] => {
  const { pattern } = adminDestination(id as AdminDestinationId);
  return [
    ["DELETE", pattern, handlers.delete ?? null],
    ["GET", pattern, handlers.get ?? null],
    ["POST", pattern, handlers.post ?? null],
  ];
};

/** Bind handlers under the paths their routes declare, ready to spread into
 * the area's route table. */
export const destinationRoutes = (handlers: DestinationHandlers): RouteTable =>
  servedRoutes(Object.entries(handlers).flatMap(routesOfDestination));

/** Define an admin route table. It refuses any route whose path no declared
 * destination serves. A route without a declaration has no audience, so the
 * role matrix and the nav cannot say who reaches it. A new route must not
 * arrive that way. The typed call signature is shared with `defineRoutes`.
 * This adds the bind-time declaration check on top. */
export const defineAdminRoutes: RouteTableFactory = (routes) => {
  const destinations = Object.values(ADMIN_SURFACE.destinations);
  for (const route of Object.keys(routes)) {
    const boundary = route.indexOf(" ");
    const pattern = routePathPatternToRegex(route.slice(boundary + 1));
    const declared = destinations.some((destination) =>
      pattern.test(oneServedPath(destination.pattern)),
    );
    if (!declared) {
      throw new Error(`No admin route is declared for "${route}"`);
    }
  }
  return defineRoutes(routes);
};
