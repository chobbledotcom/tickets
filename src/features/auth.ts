/**
 * Authentication policies, role guards, and request auth pipeline.
 */

import type { WrappedKey } from "#crypto/sealed.ts";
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
import {
  htmlResponse,
  notFoundResponse,
  redirectResponse,
} from "#routes/response.ts";
import {
  type AdminFeatureKey,
  firstDisabledFeature,
  type SiteFeature,
} from "#shared/admin-features.ts";
import {
  type AdminDestinationDef,
  ownerOnlyAudience,
} from "#shared/admin-surface/definitions.ts";
import { adminPageAudience } from "#shared/admin-surface.ts";
import type { Flash } from "#shared/flash-context.ts";
import type { FormParams } from "#shared/form-data.ts";
import { SCANNER_CSRF_MAX_AGE_S } from "#shared/limits.ts";
import type { RequestRoute, ResponseHandler } from "#shared/response-steps.ts";
import { featureOffResponse } from "#shared/rest/resource-feature.ts";
import { siteFeatures } from "#shared/site-features.ts";
import {
  type AdminLevel,
  type AdminSession,
  CONTENT_ADMIN_LEVELS,
  DOOR_ADMIN_LEVELS,
  isStaffRole,
} from "#types";

/** Session with wrapped data key for private key derivation, and user role. */
export type AuthSession = AdminSession & {
  token: string;
  wrappedDataKey: WrappedKey | null;
  userId: number;
};

/** How the request was authenticated. */
export type AuthKind = "cookie" | "apiKey";

type PolicyFeatureByMode = {
  form: SiteFeature;
  json: AdminFeatureKey;
  multipart: SiteFeature;
};

/** Policy controlling authentication, CSRF, role, feature, and body parsing. */
export type AuthPolicy<T extends BodyMode = BodyMode> = {
  body: T;
  /** Features that must all be on for this route to serve. JSON routes only
   *  gate on admin features. HTML routes can also gate on host capabilities. */
  features?: readonly PolicyFeatureByMode[T][];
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
/** Door check-in form gate: staff + the door-only `scanner`. */
export const DOOR_FORM: AuthPolicy<"form"> = {
  body: "form",
  roles: DOOR_ADMIN_LEVELS,
};
/* jscpd:ignore-end */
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

/** Forbidden failure for a role mismatch, narrowing owner-only HTML messages. */
const forbiddenFor = (
  channel: AuthChannel,
  role: AdminLevel | undefined,
  roles: readonly AdminLevel[] | undefined,
): Response =>
  authFailure(
    channel,
    "forbidden",
    ownerOnlyAudience({ role, roles }) ? "owner-only" : undefined,
  );

type PageFeatureDenial = "not-found" | "paused-agent";
type PageFeatureDenials = Partial<Record<AdminLevel, PageFeatureDenial>>;

/** Refusal when any required site feature or host capability is off. */
const featureRefusal = (
  features: readonly SiteFeature[] | undefined,
  channel: AuthChannel,
  denial: PageFeatureDenial = "not-found",
): Response | Promise<Response> | null => {
  if (!features?.length) return null;
  const missing = firstDisabledFeature(features, siteFeatures());
  if (missing === null) return null;
  if (denial === "paused-agent") return redirectResponse("/admin");
  return channel === "json"
    ? featureOffResponse(missing as AdminFeatureKey)
    : notFoundResponse();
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
  return sessionRoleAllowed(session.adminLevel, role, roles)
    ? session
    : forbiddenFor(channel, role, roles);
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

/** Build a session guard that admits any of the given roles and enforces any
 *  required site features. */
const requireRolesOr =
  (
    roles: readonly AdminLevel[],
    features?: readonly SiteFeature[],
    denials?: PageFeatureDenials,
  ) =>
  async (request: Request, handler: AuthSessionHandler): Promise<Response> => {
    const result = await requireSessionFor(request, "html", undefined, roles);
    if (isResponse(result)) return result;
    const denial = denials?.[result.adminLevel];
    const refusal = featureRefusal(features, "html", denial);
    return refusal === null ? handler(result) : refusal;
  };

/** Require a content-editing session (staff or editor). */
export const requireContentOr = requireRolesOr(CONTENT_ADMIN_LEVELS);

/** A GET page's gate, admitting the roles and features its route declares. */
export const pageGuardFor = (
  route: AdminDestinationDef,
  denials?: PageFeatureDenials,
): SessionGuard<AuthSession> =>
  requireRolesOr(route.audience, route.features, denials);

/**
 * One record page's gate: every role that can reach any route beneath it,
 * plus any features the record route requires.
 * A page with a standalone tool beneath it passes its own tab `audience`.
 */
export const recordPageGuardFor = (
  route: AdminDestinationDef,
  audience: readonly AdminLevel[] = adminPageAudience(route),
): SessionGuard<AuthSession> => requireRolesOr(audience, route.features);

const destinationPolicy =
  <T extends "form" | "multipart">(body: T) =>
  (route: AdminDestinationDef): AuthPolicy<T> => ({
    body,
    ...(route.features === undefined ? {} : { features: route.features }),
    roles: route.audience,
  });

/** A form POST's policy, admitting the roles and feature its route declares. */
export const formPolicyFor = destinationPolicy("form");

/** A multipart POST's policy, admitting the roles and feature its route
 *  declares. */
export const multipartPolicyFor = destinationPolicy("multipart");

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

/** Look up the current session (or null) and hand it to `handler`. */
export const withOptionalSession = async (
  request: Request,
  handler: ResponseHandler<[session: AuthSession | null]>,
): Promise<Response> => handler(await getAuthenticatedSession(request));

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
    : forbiddenFor(channel, policy.role, policy.roles);
};

/** Authenticate, enforce roles, validate CSRF, check features, and parse body. */
export async function withAuth<T extends BodyMode>(
  request: Request,
  policy: AuthPolicy<T>,
  handler: ResponseHandler<
    [session: AuthSession, body: ParsedBody<T>, authKind: AuthKind]
  >,
): Promise<Response> {
  const auth = await authenticateFor(request, policy);
  if (isResponse(auth)) return auth;
  const channel = channelFor(policy.body);
  const body = await parseCsrfBody(
    request,
    policy.body,
    auth.authKind === "apiKey",
    policy.csrfMaxAge,
    () => featureRefusal(policy.features, channel),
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
