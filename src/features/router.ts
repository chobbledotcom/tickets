// effects: pure
/**
 * Declarative router with pattern matching and typed route params
 */

import { groupToMap } from "#fp";
import { isValidContentType } from "#routes/content-type-rules.ts";
import type { PathMethodRoute } from "#routes/types.ts";
import { methodNotAllowed } from "#shared/method-not-allowed.ts";
import { requireValue } from "#shared/required-value.ts";
import type { ResponseHandler } from "#shared/response-steps.ts";
import {
  compileRoutePathPattern,
  ROUTE_PARAM_PATTERN,
  type RouteParamNames,
} from "#shared/route-pattern.ts";

// =============================================================================
// Type-level route param inference
// =============================================================================

/** Extract path part from "METHOD /path" pattern */
type ExtractPath<S extends string> = S extends `${string} ${infer Path}`
  ? Path
  : S;

/** Infer runtime type from param name (mirrors isNumericParam convention) */
type InferParamType<Name extends string> = Name extends `${string}Id`
  ? number
  : Name extends "id"
    ? number
    : string;

/** Build typed params object from a route pattern string */
export type RouteParamsFor<Pattern extends string> = {
  [K in RouteParamNames<ExtractPath<Pattern>>]: InferParamType<K>;
};

/** Route handler with params inferred from the route pattern */
export type TypedRouteHandler<Pattern extends string> = ResponseHandler<
  [request: Request, params: RouteParamsFor<Pattern>]
>;

// =============================================================================
// Runtime types
// =============================================================================

/** Route parameters extracted from URL patterns (ID params are auto-parsed to numbers) */
export type RouteParams = Record<string, string | number | undefined>;

/** Route handler function signature (used internally by createRouter) */
export type RouteHandlerFn = ResponseHandler<
  [request: Request, params: RouteParams]
>;

/** Compiled route with regex */
type CompiledRoute = {
  regex: RegExp;
  paramNames: string[];
  numericParams: Set<string>;
  handler: RouteHandlerFn;
};

/** A matched route: its handler plus the params pulled from the path. */
type RouteMatch = { handler: RouteHandlerFn; params: RouteParams };

/**
 * Parse route pattern "METHOD /path" into method and path parts
 */
const parseRoutePattern = (
  pattern: string,
): { method: string; path: string } => {
  const spaceIndex = pattern.indexOf(" ");
  return {
    method: pattern.slice(0, spaceIndex),
    path: pattern.slice(spaceIndex + 1),
  };
};

const routeSpecificity = (path: string): [number, number] => {
  const paramCount = (path.match(ROUTE_PARAM_PATTERN) ?? []).length;
  const literalLength = path.replaceAll(ROUTE_PARAM_PATTERN, "").length;
  return [paramCount, -literalLength];
};

const compareSpecificity = (a: string, b: string): number => {
  const [aParams, aLit] = routeSpecificity(a);
  const [bParams, bLit] = routeSpecificity(b);
  return aParams - bParams || aLit - bLit;
};

const compileRouteEntry = ([pattern, handler]: [string, RouteHandlerFn]): {
  method: string;
  route: CompiledRoute;
} => {
  const { method, path } = parseRoutePattern(pattern);
  const { regex, paramNames, numericParams } = compileRoutePathPattern(path);
  return { method, route: { handler, numericParams, paramNames, regex } };
};

/**
 * Compile all routes for efficient matching.
 *
 * Routes are sorted so more-specific patterns (fewer params, longer literals)
 * are tried first. Literal routes like "/join/complete" beat "/join/:code"
 * regardless of order. Tooling can sort route tables alphabetically without
 * changing match behaviour.
 */
const compileRoutes = (
  routes: Record<string, RouteHandlerFn>,
): Map<string, CompiledRoute[]> => {
  const sortedEntries = Object.entries(routes).toSorted(([a], [b]) =>
    compareSpecificity(parseRoutePattern(a).path, parseRoutePattern(b).path),
  );
  return groupToMap(
    (entry: { method: string; route: CompiledRoute }) => entry.method,
    (entry) => entry.route,
  )(sortedEntries.map(compileRouteEntry));
};

/**
 * Extract params from regex match using param names
 */
const extractParams = (
  paramNames: string[],
  numericParams: Set<string>,
  match: RegExpMatchArray,
): RouteParams =>
  Object.fromEntries(
    paramNames.map((name, i) => {
      const value = requireValue(
        match[i + 1],
        `Missing route capture for ${name}`,
      );
      return [name, numericParams.has(name) ? Number(value) : value];
    }),
  );

/**
 * Try to match a single route against a path
 */
const tryMatchRoute = (
  route: CompiledRoute,
  path: string,
): RouteMatch | null => {
  const match = path.match(route.regex);
  if (!match) return null;
  return {
    handler: route.handler,
    params: extractParams(route.paramNames, route.numericParams, match),
  };
};

/**
 * Match a request against compiled routes
 */
const matchRequest = (
  compiledRoutes: Map<string, CompiledRoute[]>,
  method: string,
  path: string,
): RouteMatch | null => {
  const methodRoutes = compiledRoutes.get(method);
  if (!methodRoutes) return null;

  for (const route of methodRoutes) {
    const result = tryMatchRoute(route, path);
    if (result) return result;
  }

  return null;
};

/** Check the media type only after the path and method match. The app
 * supplies the error body for the route's channel. */
export const mediaRefusalOrNull = (
  request: Request,
  path: string,
): Response | null =>
  isValidContentType(request, path)
    ? null
    : new Response(null, { status: 415 });

/**
 * Create a router function from route definitions
 */
export const createRouter = (
  routes: Record<string, RouteHandlerFn>,
  rejectMethod = methodNotAllowed,
): PathMethodRoute => {
  const compiled = compileRoutes(routes);

  return (request, path, method) => {
    const match = matchRequest(compiled, method, path);
    if (!match) {
      const allowed = Array.from(compiled.keys()).filter((candidate) =>
        compiled.get(candidate)?.some((route) => route.regex.test(path)),
      );
      return Promise.resolve(
        allowed.length ? rejectMethod(allowed.toSorted()) : null,
      );
    }
    return Promise.resolve(
      mediaRefusalOrNull(request, path) ?? match.handler(request, match.params),
    );
  };
};

/** The typed call signature of a route-table factory: each handler's params
 * are checked against the literal route key that binds it. */
export type RouteTableFactory = <T extends string>(
  routes: { [K in T]: TypedRouteHandler<K> },
) => Record<string, RouteHandlerFn>;

/**
 * Define routes with typed params inferred from route pattern strings.
 * Params ending in "Id" or named "id" are typed as number. All others are string.
 *
 * The call signature enforces per-route param types at the call site. The
 * implementation accepts the general RouteHandlerFn map that createRouter
 * expects. The implementation's parameter is wider than the call signature's,
 * which is why the cast stays out of sight behind the named type.
 */
export const defineRoutes: RouteTableFactory = (
  routes: Record<string, (...args: never) => unknown>,
): Record<string, RouteHandlerFn> => routes as Record<string, RouteHandlerFn>;
