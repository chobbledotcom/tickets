/**
 * Authentication policies, role guards, and request auth pipeline.
 */

import type { WrappedKey } from "#crypto/sealed.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  type BodyMode,
  channelFor,
  type ParsedBody,
  parseCsrfBody,
} from "#routes/auth-body.ts";
import { type AuthChannel, authFailure } from "#routes/auth-failures.ts";
import {
  getAuthenticatedApiKey,
  getAuthenticatedSession,
  getBearerToken,
} from "#routes/auth-session.ts";
import { applyFlash } from "#routes/csrf.ts";
import { htmlResponse, notFoundResponse } from "#routes/response.ts";
import {
  type AdminDestinationDef,
  ownerOnlyAudience,
} from "#shared/admin-surface/definitions.ts";
import { adminPageAudience } from "#shared/admin-surface.ts";
import type { Flash } from "#shared/flash-context.ts";
import type { FormParams } from "#shared/form-data.ts";
import { SCANNER_CSRF_MAX_AGE_S } from "#shared/limits.ts";
import type { RequestRoute, ResponseHandler } from "#shared/response-steps.ts";
import {
  type AdminLevel,
  type AdminSession,
  ALL_ADMIN_LEVELS,
  CONTENT_ADMIN_LEVELS,
  DELIVERY_ADMIN_LEVELS,
  DOOR_ADMIN_LEVELS,
  isStaffRole,
  SITE_ADMIN_LEVELS,
  STAFF_ADMIN_LEVELS,
} from "#types";

/** Session with wrapped data key for private key derivation, and user role. */
export type AuthSession = AdminSession & {
  token: string;
  wrappedDataKey: WrappedKey | null;
  userId: number;
};

/** How the request was authenticated. */
export type AuthKind = "cookie" | "apiKey";

/** Policy controlling authentication, CSRF, role, and body parsing. */
export type AuthPolicy<T extends BodyMode = BodyMode> = {
  body: T;
  /** Require exactly this role. */
  role?: AdminLevel;
  /** Allow any of these roles (use instead of `role` for multi-role gates). */
  roles?: readonly AdminLevel[];
  allowApiKey?: boolean;
  /** Override the CSRF token max-age (seconds). Defaults to the standard 1 hour. */
  csrfMaxAge?: number;
};

/**
 * Whether a session's role satisfies a gate.
 * - `roles` given: membership test.
 * - single `role` given: exact match (owner-only or agent-only gates).
 * - neither: any back-office staff (owner|manager). Delivery agents stay
 *   excluded unless a route explicitly opts them in.
 */
const sessionRoleAllowed = (
  level: AdminLevel,
  role: AdminLevel | undefined,
  roles: readonly AdminLevel[] | undefined,
): boolean => {
  if (roles) return roles.includes(level);
  if (role) return level === role;
  return isStaffRole(level);
};

/** Auth policy presets — use with withAuth to avoid repeating policy objects. */
/* jscpd:ignore-start -- declarative auth policy presets */
export const OWNER_FORM: AuthPolicy<"form"> = { body: "form", role: "owner" };
/** Content-editing form gate: staff plus the content-only `editor`. */
export const CONTENT_FORM: AuthPolicy<"form"> = {
  body: "form",
  roles: CONTENT_ADMIN_LEVELS,
};
/** Content-editing multipart gate (listing create/edit with image uploads). */
export const CONTENT_MULTIPART: AuthPolicy<"multipart"> = {
  body: "multipart",
  roles: CONTENT_ADMIN_LEVELS,
};
/** Public-site content form gate: owner + editor only. */
export const SITE_FORM: AuthPolicy<"form"> = {
  body: "form",
  roles: SITE_ADMIN_LEVELS,
};
/** Public-site content multipart gate (news-post image uploads). */
export const SITE_MULTIPART: AuthPolicy<"multipart"> = {
  body: "multipart",
  roles: SITE_ADMIN_LEVELS,
};
/** Staff-only form gate (owner + manager, not editor). */
export const STAFF_FORM: AuthPolicy<"form"> = {
  body: "form",
  roles: STAFF_ADMIN_LEVELS,
};
/** Staff-only multipart gate (warehouse image uploads). */
export const STAFF_MULTIPART: AuthPolicy<"multipart"> = {
  body: "multipart",
  roles: STAFF_ADMIN_LEVELS,
};
/** Delivery run-sheet form gate: staff + agent, not editor. */
export const DELIVERY_FORM: AuthPolicy<"form"> = {
  body: "form",
  roles: DELIVERY_ADMIN_LEVELS,
};
/** Door check-in form gate: staff + the door-only `scanner`. */
export const DOOR_FORM: AuthPolicy<"form"> = {
  body: "form",
  roles: DOOR_ADMIN_LEVELS,
};
/** Form gate that admits any authenticated user, such as logout. */
export const ANY_USER_FORM: AuthPolicy<"form"> = {
  body: "form",
  roles: ALL_ADMIN_LEVELS,
};
export const OWNER_MULTIPART: AuthPolicy<"multipart"> = {
  body: "multipart",
  role: "owner",
};
/* jscpd:ignore-end */
export const ADMIN_API: AuthPolicy<"json"> = {
  allowApiKey: true,
  body: "json",
};
/**
 * Scanner check-in API: cookie-authenticated JSON with a CSRF max-age matching
 * the session lifetime. Door roles only.
 */
export const SCANNER_JSON: AuthPolicy<"json"> = {
  body: "json",
  csrfMaxAge: SCANNER_CSRF_MAX_AGE_S,
  roles: DOOR_ADMIN_LEVELS,
};

/** Get the current cookie session, or the channel's not-authenticated failure. */
const cookieSessionOrFailure = async (
  request: Request,
  channel: AuthChannel,
): Promise<AuthSession | Response> => {
  const session = await getAuthenticatedSession(request);
  return session ?? authFailure(channel, "not-authenticated");
};

/**
 * Core session + role gate. Returns the session on success, or a
 * channel-appropriate failure Response.
 */
const requireSessionFor = async (
  request: Request,
  channel: AuthChannel,
  role?: AdminLevel,
  roles?: readonly AdminLevel[],
): Promise<AuthSession | Response> => {
  const session = await cookieSessionOrFailure(request, channel);
  if (isResponse(session)) return session;
  if (!sessionRoleAllowed(session.adminLevel, role, roles)) {
    return authFailure(
      channel,
      "forbidden",
      ownerOnlyAudience({ role, roles }) ? "owner-only" : undefined,
    );
  }
  return session;
};

const isResponse = (v: unknown): v is Response => v instanceof Response;

/** A response callback that receives the signed-in session. */
export type AuthSessionHandler = ResponseHandler<[session: AuthSession]>;

/**
 * Low-level session gate with custom no-session fallback.
 * Only checks cookie-based auth, never Bearer API keys.
 */
export const withSession = async (
  request: Request,
  handler: AuthSessionHandler,
  onNoSession: ResponseHandler,
): Promise<Response> => {
  const session = await getAuthenticatedSession(request);
  return session ? handler(session) : onNoSession();
};

/** Build a session guard that admits any of the given roles. */
const requireRolesOr =
  (roles: readonly AdminLevel[]) =>
  async (request: Request, handler: AuthSessionHandler): Promise<Response> => {
    const result = await requireSessionFor(request, "html", undefined, roles);
    return isResponse(result) ? result : handler(result);
  };

/** Require a content-editing session (staff or editor). */
export const requireContentOr = requireRolesOr(CONTENT_ADMIN_LEVELS);

/** Require a site-editing session (owner or editor). */
export const requireSiteOr = requireRolesOr(SITE_ADMIN_LEVELS);

/** Require a delivery-run-sheet session (staff or agent). */
export const requireDeliveryOr = requireRolesOr(DELIVERY_ADMIN_LEVELS);

const WAREHOUSE_AREAS: ReadonlySet<string> = new Set([
  "stockForecast",
  "stockItems",
  "stockLabels",
  "stockLocations",
  "stockPools",
  "stockScanner",
]);

/** Enforce the warehouse feature flag after role auth on warehouse HTML areas. */
export const withRouteFeatureGate = <TArgs extends unknown[]>(
  route: AdminDestinationDef,
  guard: Guard<TArgs>,
): Guard<TArgs> =>
  WAREHOUSE_AREAS.has(route.area)
    ? (request, handler) =>
        guard(request, (...args) =>
          settingsRead.features.warehouse
            ? handler(...args)
            : notFoundResponse(),
        )
    : guard;

/** A GET page's gate, admitting exactly the roles its route declares. */
export const pageGuardFor = (
  route: AdminDestinationDef,
): SessionGuard<AuthSession> =>
  withRouteFeatureGate(route, requireRolesOr(route.audience));

/**
 * One record page's gate: every role that can reach any route beneath it.
 * A page with a standalone tool beneath it passes its own tab `audience`.
 */
export const recordPageGuardFor = (
  route: AdminDestinationDef,
  audience?: readonly AdminLevel[],
): SessionGuard<AuthSession> =>
  withRouteFeatureGate(
    route,
    requireRolesOr(audience ?? adminPageAudience(route)),
  );

/** A form POST's policy, admitting exactly the roles its route declares. */
export const formPolicyFor = (
  route: AdminDestinationDef,
): AuthPolicy<"form"> => ({ body: "form", roles: route.audience });

/** A gate a route runs before its handler. */
export type Guard<TArgs extends unknown[]> = (
  request: Request,
  handler: ResponseHandler<TArgs>,
) => Promise<Response>;

/** Session guard: require auth and call handler with session. */
export type SessionGuard<TSession> = Guard<[TSession]>;

/** Turn a form auth policy into a route gate that yields its session and form. */
export const formGuard =
  (
    policy: AuthPolicy<"form">,
  ): Guard<[session: AuthSession, form: FormParams]> =>
  (request, handler) =>
    withAuth(request, policy, (session, form) => handler(session, form));

/** Factory for authenticated GET routes whose builder returns a Response. */
export const authResponsePage =
  <TSession>(requireSession: SessionGuard<TSession>) =>
  (
    build: ResponseHandler<[session: TSession, request: Request, flash: Flash]>,
  ): RequestRoute =>
  (request) =>
    requireSession(request, (session) =>
      build(session, request, applyFlash(request)),
    );

/** Factory for creating authenticated HTML page handlers. */
export const authPage =
  <TSession>(requireSession: SessionGuard<TSession>) =>
  (
    render: (
      session: TSession,
      request: Request,
      flash: Flash,
    ) => string | Promise<string>,
  ): RequestRoute =>
    authResponsePage(requireSession)(async (session, request, flash) =>
      htmlResponse(await render(session, request, flash)),
    );

/** A role's response-page helper that wraps a Response builder. */
type ResponsePageFactory = (
  build: ResponseHandler<
    [session: AuthSession, request: Request, flash: Flash]
  >,
) => RequestRoute;

/** Content-editing GET route whose builder returns a full Response. */
export const contentResponsePage: ResponsePageFactory =
  authResponsePage(requireContentOr);

/** Content-editing GET page (staff or editor). */
export const contentPage = authPage(requireContentOr);

/** Site-editing GET page (owner or editor). */
export const sitePage = authPage(requireSiteOr);

/** Delivery-run-sheet GET page (staff or agent). */
export const deliveryPage = authPage(requireDeliveryOr);

/** Look up the current session (or null) and hand it to `handler`. */
export const withOptionalSession = async (
  request: Request,
  handler: ResponseHandler<[session: AuthSession | null]>,
): Promise<Response> => handler(await getAuthenticatedSession(request));

/** Require any authenticated user. */
const requireAnyUserOr = (
  request: Request,
  handler: AuthSessionHandler,
): Promise<Response> =>
  withOptionalSession(request, (session) =>
    session ? handler(session) : authFailure("html", "not-authenticated"),
  );

/** Any-authenticated-user GET page: authenticate, apply flash, render HTML. */
export const anyUserPage = authPage(requireAnyUserOr);

/** Resolve either an API-key session or a cookie session for `policy`. */
const resolveAuth = async <T extends BodyMode>(
  request: Request,
  policy: AuthPolicy<T>,
  channel: AuthChannel,
): Promise<{ session: AuthSession; authKind: AuthKind } | Response> => {
  if (policy.allowApiKey) {
    const session = await getAuthenticatedApiKey(request);
    if (session) return { authKind: "apiKey", session };
    if (getBearerToken(request)) {
      return authFailure(channel, "invalid-api-key");
    }
  }
  const session = await cookieSessionOrFailure(request, channel);
  return isResponse(session) ? session : { authKind: "cookie", session };
};

export const authenticateFor = async <T extends BodyMode>(
  request: Request,
  policy: AuthPolicy<T>,
): Promise<{ session: AuthSession; authKind: AuthKind } | Response> => {
  const channel = channelFor(policy.body);
  const auth = await resolveAuth(request, policy, channel);
  if (isResponse(auth)) return auth;
  return sessionRoleAllowed(auth.session.adminLevel, policy.role, policy.roles)
    ? auth
    : authFailure(
        channel,
        "forbidden",
        ownerOnlyAudience({ role: policy.role, roles: policy.roles })
          ? "owner-only"
          : undefined,
      );
};

/** Unified auth pipeline: authenticate, enforce role, validate CSRF, parse body. */
export async function withAuth<T extends BodyMode>(
  request: Request,
  policy: AuthPolicy<T>,
  handler: ResponseHandler<
    [session: AuthSession, body: ParsedBody<T>, authKind: AuthKind]
  >,
): Promise<Response> {
  const auth = await authenticateFor(request, policy);
  if (isResponse(auth)) return auth;
  const body = await parseCsrfBody(
    request,
    policy.body,
    auth.authKind === "apiKey",
    policy.csrfMaxAge,
  );
  if (isResponse(body)) return body;
  return handler(auth.session, body as ParsedBody<T>, auth.authKind);
}

/** A curried POST route: authenticate under `policy`, then run `handle`. */
export const gatedPost =
  <T extends BodyMode>(policy: AuthPolicy<T>) =>
  (handle: ResponseHandler<[session: AuthSession, body: ParsedBody<T>]>) =>
  (request: Request): Promise<Response> =>
    withAuth(request, policy, handle);

/** A content-editor POST whose body carries uploaded files. */
export const contentMultipartRoute: (
  handle: ResponseHandler<[session: AuthSession, body: FormData]>,
) => RequestRoute = gatedPost(CONTENT_MULTIPART);

/** A {@link gatedPost} whose handler reads only the parsed form. */
export const formPost =
  (policy: AuthPolicy<"form">) =>
  (handle: ResponseHandler<[form: FormParams]>): RequestRoute =>
    gatedPost(policy)((_session, form) => handle(form));
