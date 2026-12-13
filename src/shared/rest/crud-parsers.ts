/** JSON body parsing and validation helpers for CRUD API modules. */

import * as v from "valibot";
import { isNotNullish } from "#fp";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { type AuthPolicy, type AuthSession, withAuth } from "#routes/auth.ts";
import {
  type ParamFault,
  paramFault,
  type Refusal,
  refusalText,
} from "#shared/param-faults.ts";
import type { ResponseHandler } from "#shared/response-steps.ts";
import { objectEntries, trimText } from "#shared/rest/api-body-fields.ts";
import {
  type AsyncResult,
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
 * @unread-fields dynamic-read: record-api.ts, child-surface.ts, and
 * api-external-sources.ts read confirm_identifier by key off the raw JSON body record.
 */
export type DeleteBody = { confirm_identifier: string };

/** Answer one parsed JSON body: run the handler, or its error response. */
export const answerParsed = async <T>(
  parsed: AsyncResult<T, Refusal>,
  run: ResponseHandler<[value: T]>,
): Promise<Response> => {
  const result = await parsed;
  return result.ok
    ? run(result.value)
    : apiErrorResponse(refusalText(result.error));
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

/** The kinds of fault in one field of a JSON body. */
export type FieldFault = ParamFault<"array" | "date" | "required" | "text">;

/**
 * Read several required non-empty string fields from a JSON body in one call.
 * Returns the trimmed values keyed by field, or a ready `{ ok: false }`
 * rejection naming the first missing/empty field.
 */
export const requireStrings = <K extends string>(
  body: Record<string, unknown>,
  keys: readonly K[],
): Result<Record<K, string>, FieldFault> => {
  const parsed = parseEach(
    (key: K): Result<readonly [K, string], FieldFault> => {
      const value = requireString(body, key);
      return value
        ? okResult([key, value] as const)
        : errorResult(paramFault("required", key, "is required"));
    },
  )(keys);
  return parsed.ok
    ? okResult(Object.fromEntries(parsed.value) as Record<K, string>)
    : parsed;
};

/** Parse one cleaned-or-refused date value, naming the field. */
const dateStringResult = (
  key: string,
  raw: string,
): Result<DateString, FieldFault> => {
  const parsed = parseDateString(raw);
  return parsed === null
    ? errorResult(paramFault("date", key, "has an invalid value"))
    : okResult(parsed);
};

/** Parse one present date text: a non-string and an unusable text both
 *  answer the field-named message. */
const presentDateString = (
  key: string,
  raw: unknown,
): Result<DateString, FieldFault> => {
  if (typeof raw !== "string") {
    return errorResult(paramFault("date", key, "has an invalid value"));
  }
  return dateStringResult(key, raw);
};

/** Read one date field's raw body value. `absent` answers an absent key
 *  with its rejection or fallback, or null when the value is present. A
 *  present value parses through the shared date rule. */
const readDateField = (
  body: Record<string, unknown>,
  key: string,
  absent: (raw: unknown) => Result<DateString, FieldFault> | null,
): Result<DateString, FieldFault> => {
  const refusal = absent(body[key]);
  if (refusal !== null) {
    return refusal;
  }
  return presentDateString(key, body[key]);
};

/** The required read's absence answer: a missing or blank key is required. */
const requiredDateAbsent =
  (key: string) =>
  (raw: unknown): Result<DateString, FieldFault> | null =>
    raw === undefined || (typeof raw === "string" && raw.trim() === "")
      ? errorResult(paramFault("required", key, "is required"))
      : null;

/** The optional read's absence answer: a missing key parses the stored
 *  fallback. */
const optionalDateAbsent =
  (key: string, fallback: string) =>
  (raw: unknown): Result<DateString, FieldFault> | null => {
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
): Result<DateString, FieldFault> =>
  readDateField(body, key, requiredDateAbsent(key));

/** Read one required text field from a JSON body: refuse a non-string with
 *  the field-named message, and require non-empty trimmed text. */
export const requireTextField = (
  body: Record<string, unknown>,
  field: string,
): Result<string, FieldFault> => {
  const raw = body[field];
  if (raw !== undefined && typeof raw !== "string") {
    return errorResult(paramFault("text", field, "must be a string"));
  }
  const value = requireString(body, field);
  return value
    ? okResult(value)
    : errorResult(paramFault("required", field, "is required"));
};

/** Read one required text that a create or an update stores: the supplied
 *  text, else the stored text, cleaned. The clean trims by default. An empty
 *  text answers the key's own message. */
export const writeRequiredText = (
  key: string,
  supplied: string | undefined,
  stored: string | null,
  clean: (text: string) => string = trimText,
): Result<string, FieldFault> => {
  const text = clean(supplied ?? stored ?? "");
  return text === ""
    ? errorResult(paramFault("text", key, "cannot be empty"))
    : okResult(text);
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
): Result<DateString, FieldFault> =>
  readDateField(body, key, optionalDateAbsent(key, fallback));

/** The shape the required-text readers share: the raw body in, one run with
 *  the cleaned text. */
export type RequiredTextReader = (
  body: Record<string, unknown>,
  run: (text: string) => Promise<Response>,
) => Promise<Response>;

/**
 * Read one child write's required `text` field, or answer the standard 400.
 * `run` receives the text.
 */
export const withRequiredText: RequiredTextReader = (body, run) =>
  answerParsed(requireStrings(body, ["text"]), ({ text }) => run(text));

/**
 * Read a required JSON-array field. A non-array answers `label must be an
 * array`. Otherwise every element runs through `parseItem` with its index. The
 * first rejection fails the whole parse.
 */
export const parseArray =
  <T, Code extends string>(
    label: string,
    parseItem: (item: unknown, index: number) => Result<T, Refusal<Code>>,
  ) =>
  (raw: unknown): Result<T[], Refusal<Code | "array">> =>
    Array.isArray(raw)
      ? parseEach(parseItem)(raw)
      : errorResult(paramFault("array", label, "must be an array"));

/** Parse one write body with the schema the resource table declares, so the
 *  server, the client, and the docs read one shape. The first valibot issue
 *  carries the wire message the caller answers. Valibot names a missing object
 *  key itself. Every declared key is present before the parse, so a missing
 *  required field answers with the message its schema declares. */
export const parseApiBody = <Schema extends v.GenericSchema>(
  schema: Schema,
  body: Record<string, unknown>,
): Result<v.InferOutput<Schema>> => {
  const entries = objectEntries(schema);
  const supplied =
    entries === null
      ? body
      : Object.fromEntries(Object.keys(entries).map((key) => [key, body[key]]));
  const parsed = v.safeParse(schema, supplied);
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
