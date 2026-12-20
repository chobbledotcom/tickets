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
  type AdminApiChild,
  type AdminApiResource,
  type AdminApiServes,
  adminApiIdParam,
  adminApiServes,
} from "#shared/admin-api-resources.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { type SnakeCased, snakeCaseKeys } from "#shared/column-names.ts";
import { withoutKeys } from "#shared/fp-records.ts";
import { requireValue } from "#shared/required-value.ts";
import type {
  CrudApiHandlers,
  CrudChildHandlers,
  CrudSideEffect,
  HydratedRows,
  ParentRowResponder,
  SideEffectCall,
  WriteBody,
  WriteMapper,
} from "#shared/rest/crud-api-types.ts";
import {
  answerParsed,
  parseApiBody,
  withApiEntity,
} from "#shared/rest/crud-parsers.ts";
import {
  type AdminRecord,
  type FullRowOf,
  type GetAllCommand,
  type InputOf,
  jsonAudienceFor,
  type RecordAnswers,
  type RecordShape,
  type RecordShapeSource,
  type StateOf,
  type WritePlan,
  type WriteVerdict,
} from "#shared/rest/record.ts";
import { apiFailureResponse } from "#shared/rest/record-failure.ts";
import { gatedByFeature } from "#shared/rest/resource-feature.ts";
import { type AsyncResult, okResult, type Result } from "#shared/result.ts";
import type { AdminSession } from "#types";

type RecordSideEffectCall<
  Entry extends AdminApiResource,
  Shape extends RecordShape,
> = SideEffectCall<
  InputOf<Shape>,
  FullRowOf<Shape>,
  WriteBody<Entry["createBodySchema"]>,
  WriteBody<Entry["updateBodySchema"]>
>;

export type RecordApiConfig<
  Entry extends AdminApiResource,
  Shape extends RecordShape,
  Prepared = void,
> = CrudApiHandlers<Entry> & {
  toCreateInput: WriteMapper<
    InputOf<Shape>,
    WriteBody<Entry["createBodySchema"]>,
    null
  >;
  /** Absent for a record that no body edits. It then serves no update route. */
  toUpdateInput?: WriteMapper<
    InputOf<Shape>,
    WriteBody<Entry["updateBodySchema"]>,
    FullRowOf<Shape>
  >;
  /** A delete can check the submitted identifier again in its transaction. */
  deleteInput?: (body: Record<string, unknown>) => unknown;
  /** A side effect run around the row write: its `validate` runs before the
   * write, its `persist` inside it. */
  sideEffect?: CrudSideEffect<
    Prepared,
    StateOf<Shape>,
    RecordSideEffectCall<Entry, Shape>
  >;
  hydrate?: (rows: FullRowOf<Shape>[]) => Promise<HydratedRows>;
  listExtras?: (session: AdminSession) => Record<string, unknown>;
  stripKeys?: readonly (keyof SnakeCased<FullRowOf<Shape>>)[];
  projectResponse?: (
    row: SnakeCased<FullRowOf<Shape>> & Record<string, unknown>,
    session: AdminSession,
  ) => Record<string, unknown>;
} & (
    | { updateFromBody?: never }
    | {
        /** The command reads its row in the transaction. Only a bad body
         *  needs a separate check on the primary. */
        existsForUpdate: (id: number, session: AuthSession) => Promise<boolean>;
        updateFromBody: (
          id: number,
          body: WriteBody<Entry["updateBodySchema"]>,
        ) => Promise<WriteVerdict<FullRowOf<Shape>>>;
      }
  );

/** The JSON API admits API keys and sessions with the destination's roles. */
export const recordJsonPolicy = (
  destination: AdminDestinationId,
): AuthPolicy<"json"> => ({
  allowApiKey: true,
  body: "json",
  roles: jsonAudienceFor(destination),
});

/** The row as the JSON API sends it: under its column names, without the
 *  keys that the resource keeps private. */
export const recordWireRow = <Row extends object>(
  row: Row,
  keys: readonly string[],
): SnakeCased<Row> & Record<string, unknown> =>
  withoutKeys(new Set(keys))(snakeCaseKeys(row)) as SnakeCased<Row> &
    Record<string, unknown>;

/** The records a resource declares for one kind of route, keyed the way the
 * table declares them. */
const declaredRecords = <Records>(
  records: Partial<Records> | undefined,
): [keyof Records & string, Records[keyof Records]][] =>
  Object.entries(records ?? {}) as [
    keyof Records & string,
    Records[keyof Records],
  ][];

/** Pair each declared entry with its corresponding required handler. */
const declaredWithHandlers = <
  Records,
  Handlers extends Record<keyof Records & string, unknown>,
>(
  records: Partial<Records> | undefined,
  handlers: Handlers | undefined,
  missingMessage: string,
): [Records[keyof Records], Handlers[keyof Records & string]][] =>
  declaredRecords<Records>(records).map(([key, item]) => [
    item,
    requireValue(handlers, missingMessage)[key],
  ]);

/** Build one declared child surface's three route entries. */
const childRouteEntries = (
  name: string,
  paramName: string,
  child: AdminApiChild,
  childApi: CrudChildHandlers,
): [string, RouteHandlerFn][] => {
  const base = `/api/admin/${name}/:${paramName}/${child.path}`;
  return [
    [`POST ${base}`, childApi.create],
    [`PUT ${base}/:${child.idParam}`, childApi.update],
    [`DELETE ${base}/:${child.idParam}`, childApi.delete],
  ];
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
  const nameField = record.nameField;
  const lookup = (id: number, session: AuthSession) =>
    record.load(id, { session });
  const stripKeys = config.stripKeys ?? [];

  const responseRow = (
    row: FullRowOf<Shape>,
    session: AdminSession,
    extraById?: ReadonlyMap<number, Record<string, unknown>>,
  ): Record<string, unknown> => {
    const extra = extraById?.get(row.id);
    const full = {
      ...recordWireRow(row, stripKeys),
      ...(extra === undefined ? {} : extra),
    };
    return config.projectResponse
      ? config.projectResponse(full, session)
      : full;
  };

  const toResponse = async (
    row: FullRowOf<Shape>,
    session: AdminSession,
  ): Promise<Record<string, unknown>> => {
    const extraById = await config.hydrate?.([row]);
    return responseRow(row, session, extraById);
  };

  const listItems = async (
    rows: FullRowOf<Shape>[],
    session: AdminSession,
  ): Promise<Record<string, unknown>[]> => {
    const extraById = await config.hydrate?.(rows);
    return rows.map((row) => responseRow(row, session, extraById));
  };

  const handleList: RouteHandlerFn = (request) =>
    withAuth(request, readPolicy, async (session) => {
      const rows = await record.getAll({ session });
      const extras = config.listExtras ? config.listExtras(session) : {};
      return jsonResponse({
        [name]: await listItems(rows, session),
        ...extras,
      });
    });

  // A replica can lack links that the write just saved.
  const respondWithRow = async (
    row: FullRowOf<Shape>,
    status: number,
    session: AdminSession,
  ): Promise<Response> => {
    const item = await runWithPrimaryReads(() => toResponse(row, session));
    return jsonResponse({ [responseKey]: item }, status);
  };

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

  const parseBody = <Key extends "createBodySchema" | "updateBodySchema">(
    key: Key,
    body: Record<string, unknown>,
  ): Result<WriteBody<Entry[Key]>> => {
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
    toInput: (parsed: WriteBody<Entry[Key]>) => AsyncResult<InputOf<Shape>>,
  ): Promise<
    Result<{ body: WriteBody<Entry[Key]>; input: InputOf<Shape> }>
  > => {
    const parsed = parseBody(key, body);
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
    raw: AsyncResult<{ body: Body; input: InputOf<Shape> }>,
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
    withAuth(request, readPolicy, (session, rawBody) =>
      runValidatedWrite(
        parseWrite("createBodySchema", rawBody, (parsed) =>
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
      ),
    );

  const paramName = adminApiIdParam(singular);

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
        parseWrite("updateBodySchema", rawBody, (parsed) =>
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
    Object.fromEntries([
      ...declaredWithHandlers<
        NonNullable<Entry["children"]>,
        NonNullable<typeof config.childHandlers>
      >(
        entry.children,
        config.childHandlers,
        `${singular} declares child routes without childHandlers`,
      ).flatMap(([child, source]) =>
        childRouteEntries(
          name,
          paramName,
          child,
          typeof source === "function" ? source(respondWithParent) : source,
        ),
      ),
      ...declaredWithHandlers<
        NonNullable<Entry["custom"]>,
        NonNullable<typeof config.customHandlers>
      >(
        entry.custom,
        config.customHandlers,
        `${singular} declares custom routes without customHandlers`,
      ).map(([custom, handler]): [string, RouteHandlerFn] => [
        `${custom.method} /api/admin/${name}/${custom.subpath}`,
        handler,
      ]),
    ]);

  const updateHandler: RouteHandlerFn | undefined =
    config.updateFromBody !== undefined
      ? (request, params) =>
          withAuth(request, readPolicy, async (session, body) => {
            const id = params[paramName] as number;
            const parsed = parseBody("updateBodySchema", body);
            if (!parsed.ok) {
              return (await config.existsForUpdate(id, session))
                ? apiErrorResponse(parsed.error)
                : apiFailureResponse(singular, { kind: "not-found" });
            }
            return respondToWrite(
              await config.updateFromBody(id, parsed.value),
              200,
              session,
            );
          })
      : config.toUpdateInput === undefined
        ? undefined
        : handleUpdate(config.toUpdateInput);
  const standard: [keyof AdminApiServes, string, RouteHandlerFn | undefined][] =
    [
      ["list", `GET /api/admin/${name}`, handleList],
      ["get", `GET /api/admin/${name}/:${paramName}`, handleGet],
      ["create", `POST /api/admin/${name}`, handleCreate],
      ["update", `PUT /api/admin/${name}/:${paramName}`, updateHandler],
      ["delete", `DELETE /api/admin/${name}/:${paramName}`, handleDelete],
    ];

  return gatedByFeature(entry, {
    ...Object.fromEntries(
      standard.flatMap(([verb, route, handler]) =>
        handler !== undefined && adminApiServes(entry, verb)
          ? [[route, handler] as const]
          : [],
      ),
    ),
    ...declaredRoutes(),
  });
};
