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
import type { ParsedBody } from "#features/auth/body.ts";
import {
  type AuthPolicy,
  authPage,
  authResponsePage,
  formGuard,
  formPolicyFor,
  type Guard,
  gatedPost,
  jsonPolicyFor,
  multipartPolicyFor,
  pageGuardFor,
  type SessionGuard,
} from "#features/auth/index.ts";
import type { AdminFeatureKey } from "#shared/admin/features.ts";
import type { AdminDestinationDef } from "#shared/admin-surface/definitions.ts";
import type {
  AdminDestinationId,
  AdminPatternFor,
} from "#shared/admin-surface/ids.ts";
import { adminDestinationAt } from "#shared/admin-surface/index.ts";
import type { FormParams } from "#shared/forms/data.ts";
import type { RequestRoute, ResponseHandler } from "#shared/response/steps.ts";
import { gateRoutesByFeature } from "#shared/rest/resource-feature.ts";
import { notFoundResponse } from "./response.ts";
import type { TypedRouteHandler } from "./router.ts";

const policyAt =
  <T extends "form" | "multipart">(
    build: (route: AdminDestinationDef) => AuthPolicy<T>,
  ) =>
  (route: string): AuthPolicy<T> =>
    build(adminDestinationAt(route));

/** A GET page's gate at a declared route. */
export const pageGuardAt = (route: string): SessionGuard =>
  pageGuardFor(adminDestinationAt(route));

const guardAt =
  <T extends "form" | "multipart">(policy: (route: string) => AuthPolicy<T>) =>
  (route: string): Guard<[body: ParsedBody<T>]> =>
    formGuard(policy(route));

/** A form POST's policy at a declared route. */
export const formPolicyAt = policyAt(formPolicyFor);

/** A form POST's gate at a declared route. */
export const formGuardAt = guardAt(formPolicyAt);

/** A multipart POST's policy at a declared route. */
export const multipartPolicyAt = policyAt(multipartPolicyFor);

const multipartGuardAt = guardAt(multipartPolicyAt);

/** A JSON route's policy at a declared route, with an optional CSRF max-age
 *  override. */
export const jsonPolicyAt = (
  route: string,
  csrfMaxAge?: number,
): AuthPolicy<"json"> => jsonPolicyFor(adminDestinationAt(route), csrfMaxAge);

/** Guards and policies derived from one declared admin destination id. */
export type DestinationGates = {
  readonly destination: AdminDestinationId;
  readonly formGuard: Guard<[form: FormParams]>;
  readonly formPolicy: AuthPolicy<"form">;
  readonly jsonPolicy: (csrfMaxAge?: number) => AuthPolicy<"json">;
  readonly multipart: (
    handle: ResponseHandler<[formData: FormData]>,
  ) => RequestRoute;
  readonly multipartGuard: Guard<[formData: FormData]>;
  readonly page: ReturnType<typeof authPage>;
  readonly pageGuard: SessionGuard;
  readonly responsePage: ReturnType<typeof authResponsePage>;
};

const gatesFor = (id: AdminDestinationId): DestinationGates => {
  const pageGuard = pageGuardAt(id);
  return {
    destination: id,
    formGuard: formGuardAt(id),
    formPolicy: formPolicyAt(id),
    jsonPolicy: (csrfMaxAge) => jsonPolicyAt(id, csrfMaxAge),
    multipart: gatedPost(multipartPolicyAt(id)),
    multipartGuard: multipartGuardAt(id),
    page: authPage(pageGuard),
    pageGuard,
    responsePage: authResponsePage(pageGuard),
  };
};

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

type GuardedDestinationHandlers = {
  readonly [Id in AdminDestinationId]?: GuardedMethodHandlers<
    AdminPatternFor<Id> & string
  >;
};

/** Bind declared destinations, deriving every route guard from each id. */
export const guardedDestinationRoutes = (
  destinations: GuardedDestinationHandlers,
): RouteTable =>
  destinationRoutes(
    Object.fromEntries(
      Object.entries(destinations).map(([id, methods]) => [
        id,
        bindGuardedMethods(
          id as AdminDestinationId,
          methods as GuardedMethodHandlers<never>,
        ),
      ]),
    ) as DestinationHandlers,
  );

/** Bind one declared destination whose id is chosen dynamically, deriving its
 *  guards from `id`. */
export const guardedDestinationRoute = <Id extends AdminDestinationId>(
  id: Id,
  methods: GuardedMethodHandlers<AdminPatternFor<Id> & string>,
): RouteTable =>
  guardedDestinationRoutes({ [id]: methods } as GuardedDestinationHandlers);

/** A POST route at a declared route whose handler returns the full Response.
 * The roles come from the route's declaration. */
export const gatedPostAt = (route: string) => gatedPost(formPolicyAt(route));

/** Run a handler under a page's gate, the audience from the route's
 * declaration. */
export const pageGuardRun = (
  route: string,
  request: Request,
  run: ResponseHandler,
): Promise<Response> => pageGuardAt(route)(request, run);

/** A GET page at a declared route, guarded by the roles that route
 * declares. */
export const authPageAt = (route: string) => authPage(pageGuardAt(route));

/** What a response page's builder receives: the request. */
type ResponsePageBuilder = ResponseHandler<[request: Request]>;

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
