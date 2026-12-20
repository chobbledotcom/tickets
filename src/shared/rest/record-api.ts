/**
 * The JSON API routes for one admin record. They are the five standard verbs,
 * the nested child surfaces, and the server-side custom routes, all over the
 * record's single write path.
 *
 * Every audience comes from the admin surface declaration of the record's page
 * routes. A record module never names a JSON policy.
 */

import { runWithPrimaryReads } from "#db/primary-reads.ts";
import { verifyIdentifierOrJsonError } from "#routes/admin/confirmation.ts";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { type AuthPolicy, type AuthSession, withAuth } from "#routes/auth.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn } from "#routes/router.ts";
import {
  type AdminApiResource,
  type AdminApiServes,
  adminApiIdParam,
} from "#shared/admin-api-resources.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { type SnakeCased, snakeCaseKeys } from "#shared/column-names.ts";
import { withoutKeys } from "#shared/fp-records.ts";
import {
  apiFaultText,
  type ParamSpecMap,
  type ParsedParams,
  readParams,
} from "#shared/param-faults.ts";
import { standardRoutes } from "#shared/records/api-routes.ts";
import {
  closedFieldsFor,
  fieldProjection,
} from "#shared/records/write-access.ts";
import { requireValue } from "#shared/required-value.ts";
import type { ResponseHandler } from "#shared/response-steps.ts";
import { parseApiBody } from "#shared/rest/api-body-fields.ts";
import type {
  ApiResult,
  AsyncApiResult,
  ParentRowResponder,
  RecordApiConfig,
  RecordSideEffectCall,
  WriteBody,
} from "#shared/rest/crud-api-types.ts";
import { answerParsed, withApiEntity } from "#shared/rest/crud-parsers.ts";
import {
  apiClosedFields,
  closedFieldErrorOrNull,
} from "#shared/rest/field-specs.ts";
import {
  type AdminRecord,
  type FullRowOf,
  type GetAllCommand,
  type InputOf,
  jsonAccessFor,
  type RecordAnswers,
  type RecordShape,
  type RecordShapeSource,
  type StateOf,
  type WritePlan,
  type WriteVerdict,
} from "#shared/rest/record.ts";
import { apiFailureResponse } from "#shared/rest/record-failure.ts";
import { declaredRecordRoutes } from "#shared/rest/resource-feature.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { AdminLevel, AdminSession } from "#types";

/** JSON API policy using the destination's roles and features. */
export const recordJsonPolicy = (
  destination: AdminDestinationId,
): AuthPolicy<"json"> => ({
  allowApiKey: true,
  body: "json",
  ...jsonAccessFor(destination),
});

/** A JSON API route gated by one admin destination's audience and features. */
export const jsonRoute = (
  destination: AdminDestinationId,
  run: ResponseHandler<
    [session: AuthSession, body: Record<string, unknown>, request: Request]
  >,
): RouteHandlerFn => {
  const policy = recordJsonPolicy(destination);
  return (request) =>
    withAuth(request, policy, (session, body) => run(session, body, request));
};

/** A JSON API route that validates declared query parameters before running `run`. */
export const jsonQueryRoute = <Specs extends ParamSpecMap>(
  destination: AdminDestinationId,
  specs: Specs,
  run: ResponseHandler<
    [values: ParsedParams<Specs>, session: AuthSession, request: Request]
  >,
): RouteHandlerFn =>
  jsonRoute(destination, (session, _body, request) => {
    const parsed = readParams(new URL(request.url).searchParams, specs);
    return parsed.ok
      ? run(parsed.value, session, request)
      : apiErrorResponse(apiFaultText(parsed.error));
  });

/** The row as the JSON API sends it: under its column names, without the
 *  keys that the resource keeps private. */
const recordWireRow = (keys: readonly string[]) => {
  const strip = keys.length === 0 ? undefined : withoutKeys(new Set(keys));
  return <Row extends object>(row: Row) => {
    const wire = snakeCaseKeys(row);
    return (strip ? strip(wire) : wire) as SnakeCased<Row> &
      Record<string, unknown>;
  };
};

/** The API lists full rows: a record whose page list reads a narrower summary
 *  gives the API its full read. The record also names its display-name
 *  column, which the JSON delete confirmation reads. */
type ApiRecord<Shape extends RecordShape> = Omit<
  AdminRecord<
    Shape,
    RecordAnswers<FullRowOf<Shape>>,
    keyof FullRowOf<Shape> & string
  >,
  "api" | "getAll"
> & {
  getAll: GetAllCommand<FullRowOf<Shape>>;
};

/**
 * Build the JSON API routes for one record.
 */
export const recordApi = <
  Entry extends AdminApiResource,
  Shape extends RecordShape,
  Prepared = void,
>(
  record: ApiRecord<NoInfer<Shape>> &
    RecordShapeSource<Shape> & { readonly api: Entry },
  config: RecordApiConfig<NoInfer<Entry>, NoInfer<Shape>, Prepared>,
): Record<string, RouteHandlerFn> => {
  const entry = record.api;
  if (!entry) {
    throw new Error(`The record for ${record.list} declares no JSON resource`);
  }
  const name = entry.path;
  const singular = entry.label;
  const responseKey = singular.toLowerCase();
  const readPolicy = recordJsonPolicy(record.list);
  const deletePolicy = recordJsonPolicy(record.deleteDestination);
  const accessKeys = entry.access ?? entry.fields;
  const nameField = record.nameField;
  const lookup = (id: number, session: AuthSession) =>
    record.load(id, { session });
  const wireRow = recordWireRow(config.stripKeys ?? []);

  const closedFieldError = (
    body: Record<string, unknown>,
    adminLevel: AdminLevel,
  ): string | null =>
    accessKeys === undefined
      ? null
      : closedFieldErrorOrNull(
          apiClosedFields(closedFieldsFor(accessKeys, adminLevel)),
          Object.keys(body).filter((key) => body[key] !== undefined),
        );

  const responseFor = async (
    rows: FullRowOf<Shape>[],
    session: AdminSession,
  ) => {
    const { project, privateKeys, listExtras } =
      config.response?.(session) ?? {};
    const projection =
      accessKeys === undefined && !privateKeys && !listExtras
        ? undefined
        : fieldProjection(accessKeys ?? [], privateKeys);
    const extraById = await config.hydrate?.(rows);
    const item = (row: FullRowOf<Shape>): Record<string, unknown> => {
      const wire = wireRow(row);
      const extra = extraById?.get(row.id);
      const full = extra === undefined ? wire : { ...wire, ...extra };
      const visible = projection
        ? (projection.project(full) as SnakeCased<FullRowOf<Shape>> &
            Record<string, unknown>)
        : full;
      return project ? project(visible) : visible;
    };
    return { item, listExtras, projection };
  };

  const toResponse = async (
    row: FullRowOf<Shape>,
    session: AdminSession,
  ): Promise<Record<string, unknown>> => {
    const { item } = await responseFor([row], session);
    return item(row);
  };

  const handleList: RouteHandlerFn = (request) =>
    withAuth(request, readPolicy, async (session) => {
      const rows = await record.getAll({ session });
      const { item, listExtras, projection } = await responseFor(rows, session);
      const extras = projection && listExtras?.(projection.features);
      return jsonResponse({ [name]: rows.map(item), ...extras });
    });

  /** Hydrate write responses against the primary so a lagging replica never
   *  serves stale links or aggregates for the row the write just committed. */
  const respondWithRow = async (
    row: FullRowOf<Shape>,
    status: number,
    session: AdminSession,
  ): Promise<Response> =>
    jsonResponse(
      {
        [responseKey]: await runWithPrimaryReads(() =>
          toResponse(row, session),
        ),
      },
      status,
    );

  /** The per-call plan a record write runs: the side effect's validation
   * before the row statement and its write inside the transaction. */
  const writePlan = (
    makeCall: (input: InputOf<Shape>) => RecordSideEffectCall<Entry, Shape>,
  ):
    | WritePlan<Prepared, StateOf<Shape>, InputOf<Shape>, FullRowOf<Shape>>
    | undefined => {
    const { sideEffect } = config;
    return sideEffect
      ? {
          persist: (tx, id, value, state) =>
            sideEffect.persist(tx, id, value, state),
          prepare: (input) => sideEffect.validate(makeCall(input)),
        }
      : undefined;
  };

  const parseOpenBody = <Key extends "createBodySchema" | "updateBodySchema">(
    key: Key,
    body: Record<string, unknown>,
    adminLevel: AdminLevel,
  ): Result<WriteBody<Entry[Key]>> => {
    const closed = closedFieldError(body, adminLevel);
    if (closed !== null) return errorResult(closed);
    const schema = entry[key];
    return schema === undefined
      ? okResult(body as WriteBody<Entry[Key]>)
      : (parseApiBody(schema, body) as Result<WriteBody<Entry[Key]>>);
  };

  /** Parse one write body with its schema, then map it to the record's input.
   *  An entry with no schema keeps the body as sent. */
  const parseWrite = async <
    Key extends "createBodySchema" | "updateBodySchema",
  >(
    key: Key,
    body: Record<string, unknown>,
    adminLevel: AdminLevel,
    toInput: (parsed: WriteBody<Entry[Key]>) => AsyncApiResult<InputOf<Shape>>,
  ): Promise<
    ApiResult<{ body: WriteBody<Entry[Key]>; input: InputOf<Shape> }>
  > => {
    const parsed = parseOpenBody(key, body, adminLevel);
    if (!parsed.ok) return parsed;
    const input = await toInput(parsed.value);
    return input.ok
      ? okResult({ body: parsed.value, input: input.value })
      : input;
  };

  const respondToWrite = (
    verdict: WriteVerdict<FullRowOf<Shape>>,
    status: number,
    session: AuthSession,
  ): Promise<Response> =>
    verdict.kind === "written"
      ? respondWithRow(verdict.row, status, session)
      : Promise.resolve(apiFailureResponse(singular, verdict));

  /** Validate one write input, run the write, and answer its verdict. */
  const runValidatedWrite = <Body>(
    raw: AsyncApiResult<{ body: Body; input: InputOf<Shape> }>,
    write: (
      input: InputOf<Shape>,
      body: Body,
    ) => Promise<WriteVerdict<FullRowOf<Shape>>>,
    status: number,
    session: AuthSession,
  ): Promise<Response> =>
    answerParsed(raw, async ({ body, input }) =>
      respondToWrite(await write(input, body), status, session),
    );

  const handleCreate: RouteHandlerFn = (request) =>
    withAuth(request, readPolicy, (session, rawBody) => {
      const access = config.authorizeCreate?.(rawBody, session);
      if (access && !access.ok)
        return apiErrorResponse(access.error, access.status);
      return runValidatedWrite(
        parseWrite("createBodySchema", rawBody, session.adminLevel, (parsed) =>
          config.toCreateInput(parsed, null, session),
        ),
        (input, body) =>
          record.create(
            input,
            writePlan((ruled) => ({ body, existing: null, input: ruled })),
            { session },
          ),
        201,
        session,
      );
    });

  const paramName = adminApiIdParam(singular, entry.idParam);

  const entityRoute = (
    handler: (
      row: FullRowOf<Shape>,
      session: AuthSession,
      body: Record<string, unknown>,
      id: number,
    ) => Promise<Response>,
    routePolicy: AuthPolicy<"json"> = readPolicy,
  ): RouteHandlerFn => {
    const getId = (
      params: Record<string, string | number | undefined>,
    ): number => params[paramName] as number;
    return (request, params) =>
      withApiEntity(
        request,
        lookup,
        getId(params),
        singular,
        (row, session, body) => handler(row, session, body, getId(params)),
        routePolicy,
      );
  };

  const handleGet = entityRoute(async (row, session) =>
    jsonResponse({ [responseKey]: await toResponse(row, session) }),
  );

  const handleUpdate = (
    toUpdateInput: NonNullable<typeof config.toUpdateInput>,
  ) =>
    entityRoute((existing, session, rawBody, id) =>
      runValidatedWrite(
        parseWrite("updateBodySchema", rawBody, session.adminLevel, (parsed) =>
          toUpdateInput(parsed, existing, session),
        ),
        (input, body) =>
          record.update(
            id,
            input,
            writePlan((ruled) => ({ body, existing, input: ruled })),
            { session },
          ),
        200,
        session,
      ),
    );

  const handleDelete = entityRoute(async (existing, session, body, id) => {
    const error = verifyIdentifierOrJsonError(
      String(existing[nameField]),
      body.confirm_identifier,
      `${singular} name`,
    );
    if (error) return apiErrorResponse(error);
    const verdict = await record.remove(id, config.deleteInput?.(body), {
      session,
    });
    if (verdict.kind !== "deleted")
      return apiFailureResponse(singular, verdict);
    return jsonResponse({ status: "ok" });
  }, deletePolicy);

  const respondWithParent: ParentRowResponder = async (
    id,
    session,
    status = 200,
  ) =>
    respondWithRow(
      requireValue(
        await record.loadAfterWrite(id),
        `${singular} ${id} was not found after its write`,
      ),
      status,
      session,
    );

  const declaredRoutes = (): Record<string, RouteHandlerFn> =>
    declaredRecordRoutes(
      entry,
      paramName,
      config.childHandlers,
      config.customHandlers,
      respondWithParent,
    );

  const handleUpdateFromBody =
    (
      run: NonNullable<typeof config.updateFromBody>,
      exists: (id: number, session: AuthSession) => Promise<boolean>,
    ): RouteHandlerFn =>
    (request, params) =>
      withAuth(request, readPolicy, async (session, body) => {
        const id = params[paramName] as number;
        const parsed = parseOpenBody(
          "updateBodySchema",
          body,
          session.adminLevel,
        );
        if (!parsed.ok) {
          return (await exists(id, session))
            ? apiErrorResponse(parsed.error)
            : apiFailureResponse(singular, { kind: "not-found" });
        }
        return respondToWrite(await run(id, parsed.value), 200, session);
      });

  const updateHandler: RouteHandlerFn | undefined =
    config.updateFromBody !== undefined
      ? handleUpdateFromBody(config.updateFromBody, config.existsForUpdate)
      : config.toUpdateInput === undefined
        ? undefined
        : handleUpdate(config.toUpdateInput);
  const handlers: Record<keyof AdminApiServes, RouteHandlerFn | undefined> = {
    create: handleCreate,
    delete: handleDelete,
    get: handleGet,
    list: config.list ?? handleList,
    update: updateHandler,
  };
  const routes = standardRoutes(entry, paramName).map(
    ({ method, pattern, verb }) =>
      [
        `${method} ${pattern}`,
        requireValue(handlers[verb], `${name} requires a ${verb} handler`),
      ] as const,
  );
  return { ...Object.fromEntries(routes), ...declaredRoutes() };
};
