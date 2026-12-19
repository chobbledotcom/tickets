/** JSON body parsing and entity route helpers for CRUD API modules. */

import { apiErrorResponse } from "#routes/api/cors.ts";
import { type AuthPolicy, type AuthSession, withAuth } from "#routes/auth.ts";
import type { RouteHandlerFn, RouteParams } from "#routes/router.ts";
import type { ResponseHandler } from "#shared/response-steps.ts";
import type { AsyncApiResult } from "#shared/rest/crud-api-types.ts";
import {
  errorResult,
  okResult,
  parseEach,
  type Result,
} from "#shared/result.ts";

/**
 * JSON body for confirmed delete endpoints
 *
 * @unread-fields dynamic-read: record-api.ts and child-surface.ts read
 * confirm_identifier by key off the raw JSON body record.
 */
export type DeleteBody = { confirm_identifier: string };

/** Bind the access policy once for routes that need no session data. */
export const apiBodyRoute =
  (policy: AuthPolicy<"json">) =>
  (
    run: (
      body: Record<string, unknown>,
      params: RouteParams,
    ) => Promise<Response>,
  ): RouteHandlerFn =>
  (request, params) =>
    withAuth(request, policy, (_session, body) => run(body, params));

/** Answer one parsed JSON body: run the handler, or its error response. */
export const answerParsed = async <T>(
  parsed: AsyncApiResult<T>,
  run: ResponseHandler<[value: T]>,
): Promise<Response> => {
  const result = await parsed;
  return result.ok
    ? run(result.value)
    : apiErrorResponse(result.error, result.status);
};

/**
 * Parse a required non-empty string field from a JSON body.
 * Returns the trimmed string or null if missing/empty.
 */
const requireString = (
  body: Record<string, unknown>,
  key: string,
): string | null =>
  typeof body[key] === "string" && body[key].trim() !== ""
    ? body[key].trim()
    : null;

/**
 * Read several required non-empty string fields from a JSON body in one call.
 * Returns the trimmed values keyed by field name, or a ready `{ ok: false }`
 * rejection naming the first missing/empty field.
 */
export const requireStrings = <K extends string>(
  body: Record<string, unknown>,
  keys: readonly K[],
): Result<Record<K, string>> => {
  const parsed = parseEach((key: K): Result<readonly [K, string]> => {
    const value = requireString(body, key);
    return value
      ? okResult([key, value] as const)
      : errorResult(`${key} is required`);
  })(keys);
  return parsed.ok
    ? okResult(Object.fromEntries(parsed.value) as Record<K, string>)
    : parsed;
};

/**
 * Read a required JSON-array field. A non-array answers `label must be an
 * array`. Otherwise every element runs through `parseItem` with its index. The
 * first rejection fails the whole parse.
 */
export const parseArray =
  <T>(label: string, parseItem: (item: unknown, index: number) => Result<T>) =>
  (raw: unknown): Result<T[]> =>
    Array.isArray(raw)
      ? parseEach(parseItem)(raw)
      : errorResult(`${label} must be an array`);

/** Callback receiving an entity row plus auth context */
export type EntityHandler<Row> = (
  row: Row,
  session: AuthSession,
  body: Record<string, unknown>,
) => Promise<Response>;

/**
 * Authenticate and load an entity by ID, returning 404 when missing. The
 * policy is required so every route declares the audience its matching admin
 * page grants, never falling back to an undeclared one.
 */
export const withApiEntity = <Row>(
  request: Request,
  lookup: (id: number, session: AuthSession) => Promise<Row | null>,
  id: number,
  notFoundLabel: string,
  handler: EntityHandler<Row>,
  policy: AuthPolicy<"json">,
): Promise<Response> =>
  withAuth(request, policy, async (session, body) => {
    const row = await lookup(id, session);
    if (!row) return apiErrorResponse(`${notFoundLabel} not found`, 404);
    return handler(row, session, body);
  });

/** A JSON API handler that needs no session: the loaded row and the raw body. */
export type RowBodyHandler<Row> = (
  row: Row,
  body: Record<string, unknown>,
) => Promise<Response>;

/** Lifts a no-session handler into the withApiEntity handler shape. */
const withSession =
  <Row>(handler: RowBodyHandler<Row>): EntityHandler<Row> =>
  (row, _session, body) =>
    handler(row, body);

/**
 * One entity's JSON API gate: the loader, its not-found label, and the auth
 * policy, bound once. Every route for the entity then loads and guards the
 * same way. The policy is required: each caller declares the audience its
 * matching admin page grants.
 */
export const apiEntityGate =
  <Row>(
    lookup: (id: number) => Promise<Row | null>,
    notFoundLabel: string,
    policy: AuthPolicy<"json">,
  ) =>
  (
    request: Request,
    id: number,
    handler: RowBodyHandler<Row>,
  ): Promise<Response> =>
    withApiEntity(
      request,
      lookup,
      id,
      notFoundLabel,
      withSession(handler),
      policy,
    );
