/** JSON body parsing and validation helpers for CRUD API modules. */

import { mapValues } from "@std/collections/map-values";
import * as v from "valibot";
import { isNotNullish } from "#fp";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { type AuthPolicy, type AuthSession, withAuth } from "#routes/auth.ts";
import type { RouteHandlerFn, RouteParams } from "#routes/router.ts";
import type { ResponseHandler } from "#shared/response-steps.ts";
import { objectEntries, trimText } from "#shared/rest/api-body-fields.ts";
import type { WriteResult } from "#shared/rest/crud-api-types.ts";
import {
  errorResult,
  okResult,
  parseEach,
  type Result,
} from "#shared/result.ts";
import {
  type DateString,
  parseDateString,
  parseDateStringOrThrow,
} from "#shared/validation/date-string.ts";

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

const parsedResponse =
  (defaultStatus: number) =>
  async <T>(
    parsed: WriteResult<T> | Promise<WriteResult<T>>,
    run: ResponseHandler<[value: T]>,
  ): Promise<Response> => {
    const result = await parsed;
    return result.ok
      ? run(result.value)
      : apiErrorResponse(result.error, result.status ?? defaultStatus);
  };

export const answerParsed = parsedResponse(422);
export const answerParsedQuery = parsedResponse(400);

/** Keep the validated body with the input that the record will save. */
export const mapWriteBody = async <Body, Input>(
  parsed: Result<Body>,
  toInput: (body: Body) => WriteResult<Input> | Promise<WriteResult<Input>>,
): Promise<WriteResult<{ body: Body; input: Input }>> => {
  if (!parsed.ok) return parsed;
  const input = await toInput(parsed.value);
  return input.ok
    ? okResult({ body: parsed.value, input: input.value })
    : input;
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

/** Parse one cleaned-or-refused date value, naming the field. */
const dateStringResult = (key: string, raw: string): Result<DateString> => {
  const parsed = parseDateString(raw);
  return parsed === null
    ? errorResult(`${key} has an invalid value`)
    : okResult(parsed);
};

/** Parse one present date text: a non-string and an unusable text both
 *  answer the field-named message. */
const presentDateString = (key: string, raw: unknown): Result<DateString> => {
  if (typeof raw !== "string") {
    return errorResult(`${key} has an invalid value`);
  }
  return dateStringResult(key, raw);
};

/** Read one date field's raw body value. `absent` answers an absent key
 *  with its rejection or fallback, or null when the value is present. A
 *  present value parses through the shared date rule. */
const readDateField = (
  body: Record<string, unknown>,
  key: string,
  absent: (raw: unknown) => Result<DateString> | null,
): Result<DateString> => {
  const refusal = absent(body[key]);
  if (refusal !== null) {
    return refusal;
  }
  return presentDateString(key, body[key]);
};

/** The required read's absence answer: a missing or blank key is required. */
const requiredDateAbsent =
  (key: string) =>
  (raw: unknown): Result<DateString> | null =>
    raw === undefined || (typeof raw === "string" && raw.trim() === "")
      ? errorResult(`${key} is required`)
      : null;

/** The optional read's absence answer: a missing key parses the stored
 *  fallback. */
const optionalDateAbsent =
  (key: string, fallback: string) =>
  (raw: unknown): Result<DateString> | null => {
    if (raw !== undefined) {
      return null;
    }
    return okResult(parseDateStringOrThrow(fallback, `${key} fallback`));
  };

/**
 * Read one required real-calendar-date field from a JSON body. The value is
 * trimmed and validated at this boundary, so the mapped input carries a
 * `DateString` no comparison can mis-order. Absent or empty answers the
 * same rejection shape as {@link requireStrings}.
 */
export const requireDateString = (
  body: Record<string, unknown>,
  key: string,
): Result<DateString> => readDateField(body, key, requiredDateAbsent(key));

/** Read one required text that a create or an update stores: the supplied
 *  text, else the stored text, cleaned. The clean trims by default. An empty
 *  text answers the key's own message. */
export const writeRequiredText = (
  key: string,
  supplied: string | undefined,
  stored: string | null,
  clean: (text: string) => string = trimText,
): Result<string> => {
  const text = clean(supplied ?? stored ?? "");
  return text === "" ? errorResult(`${key} cannot be empty`) : okResult(text);
};

/**
 * Read one optional real-calendar-date field from a JSON body. An absent key
 * keeps the fallback. A present-but-unusable value is refused with the
 * field-named message. The fallback is a stored date, so it parses through
 * the same rule before it travels as branded. A stored value the rule
 * refuses is an impossible state and stops the request loudly.
 */
export const optionalDateString = (
  body: Record<string, unknown>,
  key: string,
  fallback: string,
): Result<DateString> =>
  readDateField(body, key, optionalDateAbsent(key, fallback));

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

/** Parse one write body with the schema the resource table declares, so the
 *  server, the client, and the docs read one shape. The first valibot issue
 *  carries the wire message the caller answers. Fill missing keys so each
 *  field supplies its own message. Keep extra keys for strict schemas to refuse. */
export const parseApiBody = <Schema extends v.GenericSchema>(
  schema: Schema,
  body: Record<string, unknown>,
): Result<v.InferOutput<Schema>> => {
  const entries = objectEntries(schema);
  const declared =
    entries === null ? body : mapValues(entries, (_, key) => body[key]);
  const parsed = v.safeParse(
    schema,
    schema.type === "strict_object" ? { ...body, ...declared } : declared,
  );
  return parsed.success
    ? okResult(parsed.output)
    : errorResult(parsed.issues[0].message);
};

/**
 * Parse an optional slug field from a JSON body for update operations.
 * Returns the normalized slug and computed index, falling back to the existing slug.
 */
export const parseUpdateSlug = async <Index extends string>(
  body: Record<string, unknown>,
  existing: string,
  normalize: (slug: string) => string,
  computeIndex: (slug: string) => Promise<Index>,
): Promise<{ slug: string; slugIndex: Index }> => {
  const slug = isNotNullish(body.slug)
    ? normalize(String(body.slug))
    : existing;
  return { slug, slugIndex: await computeIndex(slug) };
};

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
