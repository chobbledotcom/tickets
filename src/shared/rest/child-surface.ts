/** Admin API writes for nested child surfaces under a record. */
import type * as v from "valibot";
import { verifyIdentifierOrJsonError } from "#routes/admin/confirmation.ts";
import { apiErrorResponse } from "#routes/api/cors.ts";
import type { AuthSession } from "#routes/auth.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn, RouteParams } from "#routes/router.ts";
import {
  type AdminApiChild,
  type AdminApiResource,
  adminApiIdParam,
} from "#shared/admin-api-resources.ts";
import type { defineTextForm } from "#shared/forms/definition.ts";
import { effectiveMaxLength } from "#shared/forms/field.ts";
import { maxLengthError } from "#shared/forms/text-cap.ts";
import type {
  CrudChildHandlers,
  ParentRowResponder,
  TextChildMutations,
} from "#shared/rest/crud-api-types.ts";
import {
  answerParsed,
  type EntityHandler,
  parseApiBody,
  withApiEntity,
} from "#shared/rest/crud-parsers.ts";
import type {
  LoadAfterWriteCommand,
  RecordSurface,
} from "#shared/rest/record.ts";
import { recordJsonPolicy } from "#shared/rest/record-api.ts";

/** One declared child surface whose create and update bodies have schemas. */
type SchemaChild = AdminApiChild & {
  readonly createBodySchema: v.GenericSchema;
  readonly updateBodySchema: v.GenericSchema;
};

/** A record whose API entry declares one or more nested child surfaces. */
type RecordWithChildren<
  Parent,
  Key extends string,
  ChildSpec extends SchemaChild = SchemaChild,
> = RecordSurface & {
  readonly api: AdminApiResource & {
    readonly children: Record<Key, ChildSpec>;
  };
  readonly loadAfterWrite: LoadAfterWriteCommand<Parent>;
};

const childNotFound = (label: string) =>
  apiErrorResponse(`${label} not found`, 404);

/** Build a child surface's JSON API handlers (create, update, delete) from its
 *  parent record, ready to pass to `recordApi`'s `childHandlers`. Parent auth,
 *  primary-pinned parent lookup, child lookup with 404, schema body parsing,
 *  and confirmed delete live here once. */
export const recordChild = <
  ChildKey extends string,
  ChildSpec extends SchemaChild,
  Parent extends AddParent,
  Child,
  AddParent extends { id: number } = Parent,
>(
  record: RecordWithChildren<Parent, ChildKey, ChildSpec>,
  childKey: ChildKey,
  config: {
    childLabel: string;
    confirmLabel: string;
    confirmText: (child: Child) => string;
    create: (
      parent: AddParent,
      body: v.InferOutput<ChildSpec["createBodySchema"]>,
      session: AuthSession,
      respond: ParentRowResponder,
    ) => Promise<Response>;
    loadChild: (
      parent: Parent,
      childId: number,
    ) => Child | null | undefined | Promise<Child | null | undefined>;
    loadForAdd?: LoadAfterWriteCommand<AddParent>;
    remove: (parent: Parent, child: Child) => Promise<unknown>;
    update: (
      parent: Parent,
      child: Child,
      body: v.InferOutput<ChildSpec["updateBodySchema"]>,
      session: AuthSession,
      respond: ParentRowResponder,
    ) => Promise<Response>;
  },
): ((respond: ParentRowResponder) => CrudChildHandlers) => {
  const parentParam = adminApiIdParam(record.api.label, record.api.idParam);
  const childSpec = record.api.children[childKey];
  const childParam = childSpec.idParam;
  const policy = recordJsonPolicy(record.list);
  const { loadForAdd = record.loadAfterWrite } = config;

  const withParent = <Row>(
    request: Request,
    params: RouteParams,
    load: LoadAfterWriteCommand<Row>,
    run: EntityHandler<Row>,
  ) =>
    withApiEntity(
      request,
      load,
      params[parentParam] as number,
      record.api.label,
      run,
      policy,
    );

  const withChild =
    (
      run: (
        parent: Parent,
        ...args: Parameters<EntityHandler<Child>>
      ) => Promise<Response>,
    ): RouteHandlerFn =>
    (request, params) =>
      withParent(
        request,
        params,
        record.loadAfterWrite,
        async (parent, session, body) => {
          const child = await config.loadChild(
            parent,
            params[childParam] as number,
          );
          return child
            ? run(parent, child, session, body)
            : childNotFound(config.childLabel);
        },
      );

  return (respond) => ({
    create: (request, params) =>
      withParent(request, params, loadForAdd, (parent, session, rawBody) =>
        answerParsed(
          parseApiBody(childSpec.createBodySchema, rawBody),
          (body) => config.create(parent, body, session, respond),
        ),
      ),
    delete: withChild(async (parent, child, _session, body) => {
      const error = verifyIdentifierOrJsonError(
        config.confirmText(child),
        body.confirm_identifier,
        config.confirmLabel,
      );
      if (error) return apiErrorResponse(error, 422);
      await config.remove(parent, child);
      return jsonResponse({ status: "ok" });
    }),
    update: withChild((parent, child, session, rawBody) =>
      answerParsed(parseApiBody(childSpec.updateBodySchema, rawBody), (body) =>
        config.update(parent, child, body, session, respond),
      ),
    ),
  });
};

type TextOptionChild = AdminApiChild & {
  readonly createBodySchema: v.GenericSchema<unknown, { text: string }>;
  readonly updateBodySchema: v.GenericSchema<unknown, { text: string }>;
};

/** Build a text-named child's JSON API handlers directly from its parent
 *  record, ready to pass to `recordApi`'s `childHandlers`. The child list is
 *  read from the parent row under `childKey`. */
export const recordTextChild = <
  ChildKey extends string,
  Child extends { id: number; text: string },
  ParentFacts extends { id: number },
  Parent extends ParentFacts & Record<ChildKey, readonly Child[]>,
>(
  record: RecordWithChildren<Parent, ChildKey, TextOptionChild>,
  childKey: ChildKey,
  editor: {
    form: ReturnType<typeof defineTextForm<"text">>;
    writes: TextChildMutations<ParentFacts, Child>;
  },
): ((respond: ParentRowResponder) => CrudChildHandlers) => {
  const { add, loadForAdd, noun, remove, rename } = editor.writes;
  const [field] = editor.form.fields;
  const limit = effectiveMaxLength(field);
  const saveText = async (
    parent: ParentFacts,
    child: Child | null,
    { text }: { text: string },
    session: AuthSession,
    respond: ParentRowResponder,
  ): Promise<Response> => {
    const error = maxLengthError(field.label, limit, text);
    if (error) return apiErrorResponse(error, 422);
    if (child) {
      const saved = await rename(parent, child, text);
      return saved ? respond(parent.id, session) : childNotFound(noun);
    }
    const refusal = await add(parent, text);
    if (refusal) return apiErrorResponse(refusal, 409);
    return respond(parent.id, session, 201);
  };
  return recordChild(record, childKey, {
    childLabel: noun,
    confirmLabel: field.label,
    confirmText: (child) => child.text,
    create: (parent, body, session, respond) =>
      saveText(parent, null, body, session, respond),
    loadChild: (parent, childId) =>
      parent[childKey].find((row) => row.id === childId),
    loadForAdd,
    remove,
    update: saveText,
  });
};
