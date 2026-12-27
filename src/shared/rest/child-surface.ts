/** Admin API writes for nested child surfaces under a record. */
import type * as v from "valibot";
import { verifyIdentifierOrJsonError } from "#features/admin/confirmation.ts";
import { apiErrorResponse } from "#features/api/cors.ts";
import type { AuthSession } from "#features/auth.ts";
import { jsonResponse } from "#features/response.ts";
import type { RouteHandlerFn, RouteParams } from "#features/router.ts";
import { t } from "#i18n";
import {
  type AdminApiChild,
  type AdminApiResource,
  adminApiIdParam,
} from "#shared/admin-api-resources.ts";
import { tooLongErrorOrNull } from "#shared/forms/text-cap.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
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

/** Build a child surface's JSON API handlers (create, update, delete) from its
 *  parent record, ready to pass to `recordApi`'s `childHandlers`. Parent auth,
 *  primary-pinned parent lookup, child lookup with 404, schema body parsing,
 *  and confirmed delete live here once. */
const childNotFound = (label: string) =>
  apiErrorResponse(`${label} not found`, 404);

export const recordChild = <
  ChildKey extends string,
  ChildSpec extends SchemaChild,
  Parent extends { id: number },
  Child,
>(
  record: RecordWithChildren<Parent, ChildKey, ChildSpec>,
  childKey: ChildKey,
  config: {
    childLabel: string;
    confirmLabel: string;
    confirmText: (child: Child) => string;
    create: (
      parent: Parent,
      body: v.InferOutput<ChildSpec["createBodySchema"]>,
      session: AuthSession,
      respond: ParentRowResponder,
    ) => Promise<Response>;
    loadChild: (
      parent: Parent,
      childId: number,
    ) => Child | null | undefined | Promise<Child | null | undefined>;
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

  const withParent = (
    request: Request,
    params: RouteParams,
    run: EntityHandler<Parent>,
  ) =>
    withApiEntity(
      request,
      record.loadAfterWrite,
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
      withParent(request, params, async (parent, session, body) => {
        const child = await config.loadChild(
          parent,
          params[childParam] as number,
        );
        return child
          ? run(parent, child, session, body)
          : childNotFound(config.childLabel);
      });

  return (respond) => ({
    create: (request, params) =>
      withParent(request, params, (parent, session, rawBody) =>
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
      if (error) return apiErrorResponse(error);
      if ((await config.remove(parent, child)) === false) {
        return childNotFound(config.childLabel);
      }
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
  Parent extends { id: number } & Record<ChildKey, readonly Child[]>,
>(
  record: RecordWithChildren<Parent, ChildKey, TextOptionChild>,
  childKey: ChildKey,
  config: {
    childLabel: string;
    refuseAdd?: (parent: Parent) => Response | null;
    textLabelKey: string;
    writes: TextChildMutations<Parent, Child>;
  },
): ((respond: ParentRowResponder) => CrudChildHandlers) => {
  const { add, remove, rename } = config.writes;
  const saveText = async (
    parent: Parent,
    child: Child | null,
    text: string,
    session: AuthSession,
    respond: ParentRowResponder,
  ): Promise<Response> => {
    const error = tooLongErrorOrNull([
      { label: t(config.textLabelKey), max: MAX_INPUT_LENGTH, text },
    ]);
    if (error) return apiErrorResponse(error);
    if (child === null) {
      const refusal = config.refuseAdd?.(parent);
      if (refusal) return refusal;
      await add(parent, text);
      return respond(parent.id, session, 201);
    }
    return (await rename(parent, child, text))
      ? respond(parent.id, session)
      : childNotFound(config.childLabel);
  };
  return recordChild(record, childKey, {
    childLabel: config.childLabel,
    get confirmLabel() {
      return t(config.textLabelKey);
    },
    confirmText: (child) => child.text,
    create: (parent, { text }, session, respond) =>
      saveText(parent, null, text, session, respond),
    loadChild: (parent, childId) =>
      parent[childKey].find((row) => row.id === childId),
    remove,
    update: (parent, child, { text }, session, respond) =>
      saveText(parent, child, text, session, respond),
  });
};
