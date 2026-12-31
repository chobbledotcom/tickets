/** Admin API writes for nested child surfaces under a record. */
import type * as v from "valibot";
import {
  knownPart,
  type PagePart,
  projectPart,
  readWhenPresent,
} from "#db/fill-together.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import { verifyIdentifierOrJsonError } from "#features/admin/confirmation.ts";
import { apiErrorResponse } from "#features/api/cors.ts";
import { type AuthSession, withAuth } from "#features/auth/index.ts";
import { jsonResponse } from "#features/http/response.ts";
import type { RouteHandlerFn, RouteParams } from "#features/http/router.ts";
import { t } from "#i18n";
import {
  type AdminApiChild,
  type AdminApiResource,
  adminApiIdParam,
} from "#shared/admin-api/resources.ts";
import { tooLongErrorOrNull } from "#shared/forms/text-cap.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { type Refusal, refusalText } from "#shared/param-faults.ts";
import { requireValue } from "#shared/required-value.ts";
import { okResult, type Result } from "#shared/result.ts";
import type {
  CrudChildHandlers,
  ParentRowResponder,
  TextChildMutations,
} from "./crud-api-types.ts";
import {
  answerParsed,
  type EntityHandler,
  parseApiBody,
  withApiEntity,
} from "./crud-parsers.ts";
import type { LoadAfterWriteCommand, RecordSurface } from "./record.ts";
import { recordJsonPolicy } from "./record-api.ts";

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

const childDoor = (
  record: RecordSurface & { readonly api: AdminApiResource },
) => ({
  parentParam: adminApiIdParam(record.api.label, record.api.idParam),
  policy: recordJsonPolicy(record.list),
});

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
  const { parentParam, policy } = childDoor(record);
  const childSpec = record.api.children[childKey];
  const childParam = childSpec.idParam;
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

/** Build a batched child list GET handler: reads parent and child rows in one
 *  primary-pinned round trip, returning 404 when the parent is missing. */
export const recordChildList = <Parent extends { id: number }, Filter, Items>(
  record: RecordSurface & {
    readonly api: AdminApiResource;
    readonly onePart?: ((id: number) => PagePart<Parent | null>) | undefined;
  },
  config: {
    parse: (params: URLSearchParams) => Result<Filter, Refusal>;
    part: (
      parentId: number,
      filter: Filter,
    ) => PagePart<Items> | Promise<PagePart<Items>>;
    respond: (parent: Parent, items: Items) => Response;
  },
): RouteHandlerFn => {
  const { parentParam, policy } = childDoor(record);
  return (request, params) => {
    const id = params[parentParam] as number;
    const parsed = config.parse(new URL(request.url).searchParams);
    return withAuth(request, policy, async () => {
      const onePart = requireValue(
        record.onePart,
        `${record.api.label} lacks onePart`,
      );
      const loaded = await runWithPrimaryReads(async () =>
        readWhenPresent(onePart(id), {
          items: parsed.ok
            ? projectPart(await config.part(id, parsed.value), okResult)
            : knownPart(parsed),
        }),
      );
      if (loaded === null) return childNotFound(record.api.label);
      return loaded.items.ok
        ? config.respond(loaded.primary, loaded.items.value)
        : apiErrorResponse(refusalText(loaded.items.error));
    });
  };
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
  config: {
    childLabel: string;
    loadForAdd: LoadAfterWriteCommand<ParentFacts>;
    refuseAdd?: (parent: ParentFacts) => Response | null;
    textLabelKey: string;
    writes: TextChildMutations<ParentFacts, Child>;
  },
): ((respond: ParentRowResponder) => CrudChildHandlers) => {
  const { add, remove, rename } = config.writes;
  const saveText = async (
    parent: ParentFacts,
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
    loadForAdd: config.loadForAdd,
    remove,
    update: (parent, child, { text }, session, respond) =>
      saveText(parent, child, text, session, respond),
  });
};
