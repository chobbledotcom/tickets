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
} from "#routes/admin/route-tables.ts";
import type { ParsedBody } from "#routes/auth-body.ts";
import type { TypedRouteHandler } from "#routes/router.ts";
import type { AdminDestinationDef } from "#shared/admin-surface/definitions.ts";
import {
  type AdminDestinationId,
  type AdminPatternFor,
  adminDestinationAt,
} from "#shared/admin-surface.ts";
import type { Flash } from "#shared/flash-context.ts";
import type { FormParams } from "#shared/form-data.ts";
import type { RequestRoute, ResponseHandler } from "#shared/response-steps.ts";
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
  multipartPolicyFor,
  pageGuardFor,
  type SessionGuard,
} from "./auth.ts";

/** A GET page's gate at a declared route. */
export const pageGuardAt = (route: string): SessionGuard<AuthSession> =>
  pageGuardFor(adminDestinationAt(route));

const policyAt =
  <T extends "form" | "multipart">(
    build: (route: AdminDestinationDef) => AuthPolicy<T>,
  ) =>
  (route: string): AuthPolicy<T> =>
    build(adminDestinationAt(route));

const guardAt =
  <T extends "form" | "multipart">(policy: (route: string) => AuthPolicy<T>) =>
  (route: string): Guard<[session: AuthSession, body: ParsedBody<T>]> =>
    formGuard(policy(route));

/** A form POST's policy at a declared route. */
export const formPolicyAt = policyAt(formPolicyFor);

/** A form POST's gate at a declared route. */
export const formGuardAt = guardAt(formPolicyAt);

/** A multipart POST's policy at a declared route. */
export const multipartPolicyAt = policyAt(multipartPolicyFor);

/** A multipart POST's gate at a declared route. */
export const multipartGuardAt = guardAt(multipartPolicyAt);

/** A JSON route's policy at a declared route, with an optional CSRF max-age
 *  override. */
export const jsonPolicyAt = (
  route: string,
  csrfMaxAge?: number,
): AuthPolicy<"json"> => jsonPolicyFor(adminDestinationAt(route), csrfMaxAge);

/** Guards and policies derived from one declared admin destination id. */
export type DestinationGates = {
  readonly destination: AdminDestinationId;
  readonly formGuard: Guard<[session: AuthSession, form: FormParams]>;
  readonly formPolicy: AuthPolicy<"form">;
  readonly jsonPolicy: (csrfMaxAge?: number) => AuthPolicy<"json">;
  readonly multipart: (
    handle: ResponseHandler<[session: AuthSession, formData: FormData]>,
  ) => RequestRoute;
  readonly multipartGuard: Guard<[session: AuthSession, formData: FormData]>;
  readonly page: ReturnType<typeof authPage<AuthSession>>;
  readonly pageGuard: SessionGuard<AuthSession>;
  readonly responsePage: ReturnType<typeof authResponsePage<AuthSession>>;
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

type GuardedDestinationHandlers = {
  readonly [Id in AdminDestinationId]?: GuardedMethodHandlers<
    AdminPatternFor<Id> & string
  >;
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

/** Bind one declared destination whose id is chosen dynamically (for example in
 *  a shared stock or scanner factory), deriving its guards from `id`. */
export const guardedDestinationRoute = <Id extends AdminDestinationId>(
  id: Id,
  methods: GuardedMethodHandlers<AdminPatternFor<Id> & string>,
): RouteTable =>
  destinationRoutes({
    [id]: bindGuardedMethods(id, methods as GuardedMethodHandlers<never>),
  } as DestinationHandlers);

/** Bind admin routes under their declared destination paths. Each handler
 *  derives its guard from the destination key so paths and guards stay in sync. */
export const guardedDestinationRoutes = (
  handlers: GuardedDestinationHandlers,
): RouteTable =>
  destinationRoutes(
    Object.fromEntries(
      Object.entries(handlers).map(([id, methods]) => [
        id,
        bindGuardedMethods(
          id as AdminDestinationId,
          methods as GuardedMethodHandlers<never>,
        ),
      ]),
    ) as DestinationHandlers,
  );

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
