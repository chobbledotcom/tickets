/**
 * The gates and policies that take their roles from a declared route. A gate
 * names its route by the declaration's id, or by the path its route table key
 * uses (see "Keep methods flat" in AGENTS.md). `admin-surface/areas.ts` stays
 * the one place a role is written down, and
 * `test/integration/admin-role-matrix.test.ts` proves each gate still agrees
 * with its declaration.
 */

import {
  type DestinationHandlers,
  destinationRoutes,
  type RouteTable,
} from "#features/admin/route-tables.ts";
import { notFoundResponse } from "#features/response.ts";
import type { TypedRouteHandler } from "#features/router.ts";
import type { AdminFeatureKey } from "#shared/admin-features.ts";
import type {
  AdminDestinationId,
  AdminPatternFor,
} from "#shared/admin-surface/ids.ts";
import { adminDestinationAt } from "#shared/admin-surface.ts";
import type { Flash } from "#shared/flash-context.ts";
import type { FormParams } from "#shared/form-data.ts";
import type { RequestRoute, ResponseHandler } from "#shared/response-steps.ts";
import { gateRoutesByFeature } from "#shared/rest/resource-feature.ts";
import {
  type AuthPolicy,
  type AuthSession,
  authPage,
  authResponsePage,
  formGuard,
  formPolicyFor,
  type Guard,
  gatedPost,
  jsonPolicyFor,
  pageGuardFor,
  type SessionGuard,
} from "./auth.ts";

/** A GET page's gate at a declared route. */
export const pageGuardAt = (route: string): SessionGuard<AuthSession> =>
  pageGuardFor(adminDestinationAt(route));

/** A form POST's policy at a declared route. */
export const formPolicyAt = (route: string): AuthPolicy<"form"> =>
  formPolicyFor(adminDestinationAt(route));

/** A form POST's gate at a declared route. */
export const formGuardAt = (
  route: string,
): Guard<[session: AuthSession, form: FormParams]> =>
  formGuard(formPolicyAt(route));

/** A JSON route's policy at a declared route, with an optional CSRF max-age
 *  override. */
export const jsonPolicyAt = (
  route: string,
  csrfMaxAge?: number,
): AuthPolicy<"json"> => jsonPolicyFor(adminDestinationAt(route), csrfMaxAge);

/** Guards and policies derived from one declared admin destination id. */
export type DestinationGates = {
  readonly jsonPolicy: (csrfMaxAge?: number) => AuthPolicy<"json">;
};

const gatesFor = (id: AdminDestinationId): DestinationGates => ({
  jsonPolicy: (csrfMaxAge) => jsonPolicyAt(id, csrfMaxAge),
});

type GuardedMethod<Pattern extends string> = (
  gates: DestinationGates,
) => TypedRouteHandler<Pattern>;

type GuardedMethodHandlers<Pattern extends string> = {
  readonly delete?: GuardedMethod<Pattern>;
  readonly get?: GuardedMethod<Pattern>;
  readonly post?: GuardedMethod<Pattern>;
};

const bindGuardedMethods = (
  id: AdminDestinationId,
  methods: GuardedMethodHandlers<never>,
) => {
  const gates = gatesFor(id);
  return Object.fromEntries(
    Object.entries(methods).map(([method, build]) => [method, build(gates)]),
  );
};

/** Bind one declared destination whose id is chosen dynamically, deriving its
 *  guards from `id`. */
export const guardedDestinationRoute = <Id extends AdminDestinationId>(
  id: Id,
  methods: GuardedMethodHandlers<AdminPatternFor<Id> & string>,
): RouteTable =>
  destinationRoutes({
    [id]: bindGuardedMethods(id, methods as GuardedMethodHandlers<never>),
  } as DestinationHandlers);

/** A POST route at a declared route whose handler returns the full Response.
 * The roles come from the route's declaration. */
export const gatedPostAt = (route: string) => gatedPost(formPolicyAt(route));

/** Run a session handler under a page's gate, the audience from the route's
 * declaration. */
export const pageGuardRun = (
  route: string,
  request: Request,
  run: ResponseHandler<[session: AuthSession]>,
): Promise<Response> => pageGuardAt(route)(request, run);

/** A GET page at a declared route, guarded by the roles that route
 * declares. */
export const authPageAt = (route: string) => authPage(pageGuardAt(route));

/** What a response page's builder returns from: the session, the request, and
 * the flashed message values. */
type ResponsePageBuilder = ResponseHandler<
  [session: AuthSession, request: Request, flash: Flash]
>;

/** One guarded GET route, keyed by the pattern it serves, ready to spread into
 * a route table. */
type AuthResponsePageRoutes<Pattern extends string> = {
  [K in `GET ${Pattern}`]: RequestRoute;
};

/** A GET page whose builder returns the full Response. The page can then 404
 * or redirect instead of rendering one. The route key comes from the pattern,
 * so a page is always bound where its gate read the roles. */
export const authResponsePageRoute =
  <Pattern extends string>(pattern: Pattern) =>
  (build: ResponsePageBuilder): AuthResponsePageRoutes<Pattern> =>
    ({
      [`GET ${pattern}`]: authResponsePage(pageGuardAt(pattern))(build),
    }) as AuthResponsePageRoutes<Pattern>;

const routePath = (route: string): string => {
  const path = route.slice(route.indexOf(" ") + 1);
  return path.endsWith("/:tab") ? path.slice(0, -"/:tab".length) : path;
};

/** Refuse every route in `routes` with 404 while `feature` is off. Run the
 *  route's role gate first so outsiders keep 403 or login redirects. */
export const featureRoutes = (
  feature: AdminFeatureKey,
  routes: RouteTable,
): RouteTable =>
  gateRoutesByFeature(feature, routes, (route) => {
    const guard = pageGuardAt(routePath(route));
    return (request) => guard(request, () => notFoundResponse());
  });
