/**
 * One child surface's write routes, on the attribute-options and answers
 * pattern. The gate loads the parent row. It then picks one child by the id
 * params the routes carry. The two route builders give a resource its child
 * update and delete handlers. The resource spells only its own write and
 * log calls.
 */

import { byId } from "#fp";
import { verifyIdentifierOrJsonError } from "#routes/admin/confirmation.ts";
import { apiErrorResponse } from "#routes/api/cors.ts";
import type { AuthPolicy, AuthSession } from "#routes/auth.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn, RouteParams } from "#routes/router.ts";
import {
  type AdminApiChild,
  type AdminApiResource,
  adminApiIdParam,
} from "#shared/admin-api-resources.ts";
import type {
  CrudChildHandlers,
  ParentRowResponder,
  TextChildMutations,
} from "#shared/rest/crud-api-types.ts";
import {
  type RequiredTextReader,
  withApiEntity,
  withRequiredText,
} from "#shared/rest/crud-parsers.ts";
import type {
  LoadAfterWriteCommand,
  RecordSurface,
} from "#shared/rest/record.ts";
import { recordJsonPolicy } from "#shared/rest/record-api.ts";

/** One child-surface handler receiving the loaded row, body, and session. */
type ChildSurfaceHandler<Row> = (
  row: Row,
  body: Record<string, unknown>,
  session: AuthSession,
) => Promise<Response>;

/** One child text-update step receiving parent, child, text, and session. */
type ChildTextWrite<Parent, Child> = (
  parent: Parent,
  child: Child,
  text: string,
  session: AuthSession,
) => Promise<Response>;

/** The write routes one child surface answers. */
export type ApiChildSurface<Parent, Child extends { id: number }> = {
  /** One child row's confirmed-delete route. The confirmation must match
   *  the child's display text. The delete answers the shared plain ok. */
  confirmedDelete: (
    textOf: (child: Child) => string,
    label: string,
    destroy: (parent: Parent, child: Child) => Promise<void>,
  ) => RouteHandlerFn;
  /** The parent gate a child create runs through. The parent read pins to
   *  the primary. A lagging replica cannot miss the row the create made. */
  parent: (
    request: Request,
    params: RouteParams,
    handler: ChildSurfaceHandler<Parent>,
  ) => Promise<Response>;
  /** One child row's text-update route. The reader parses the body's text.
   *  The write renames the child with its own log. The answer carries the
   *  parent envelope. */
  textUpdate: (
    reader: RequiredTextReader,
    write: ChildTextWrite<Parent, Child>,
  ) => RouteHandlerFn;
};

/**
 * One child surface's write routes. The `lookup` is the primary-pinned
 * parent read. `childrenOf` lists the parent's children in display order.
 * The labels name the parent and the child in their not-found answers. The
 * id params are the route segments the write routes read.
 */
export const apiChildSurface = <Parent, Child extends { id: number }>(config: {
  childIdParam: string;
  childLabel: string;
  childrenOf: (parent: Parent) => readonly Child[];
  lookup: (id: number) => Promise<Parent | null>;
  parentIdParam: string;
  parentLabel: string;
  policy: AuthPolicy<"json">;
}): ApiChildSurface<Parent, Child> => {
  const parent: ApiChildSurface<Parent, Child>["parent"] = (
    request,
    params,
    handler,
  ) =>
    withApiEntity(
      request,
      config.lookup,
      params[config.parentIdParam] as number,
      config.parentLabel,
      (row, session, body) => handler(row, body, session),
      config.policy,
    );
  const child = (
    request: Request,
    params: RouteParams,
    handler: ChildSurfaceHandler<{ child: Child; parent: Parent }>,
  ): Promise<Response> =>
    parent(request, params, (row, body, session) => {
      const childId = params[config.childIdParam] as number;
      const childRow = byId(config.childrenOf(row)).get(childId);
      if (!childRow) {
        return Promise.resolve(
          apiErrorResponse(`${config.childLabel} not found`, 404),
        );
      }
      return handler({ child: childRow, parent: row }, body, session);
    });
  return {
    confirmedDelete: (textOf, label, destroy) => (request, params) =>
      child(request, params, async ({ child: gone, parent }, body) => {
        const error = verifyIdentifierOrJsonError(
          textOf(gone),
          body.confirm_identifier,
          label,
        );
        if (error) return apiErrorResponse(error);
        await destroy(parent, gone);
        return jsonResponse({ status: "ok" });
      }),
    parent,
    textUpdate: (reader, write) => (request, params) =>
      child(request, params, ({ child: renamed, parent }, body, session) =>
        reader(body, (text) => write(parent, renamed, text, session)),
      ),
  };
};

/** The three write routes every text-named child surface shares: create under
 *  the parent, rename one child, and delete one child by its text. */
export const childTextHandlers = <
  Parent,
  Child extends { id: number },
>(config: {
  create: (
    parent: Parent,
    text: string,
    session: AuthSession,
  ) => Promise<Response>;
  destroy: (parent: Parent, child: Child) => Promise<void>;
  label: string;
  reader: RequiredTextReader;
  surface: ApiChildSurface<Parent, Child>;
  textOf: (child: Child) => string;
  update: ChildTextWrite<Parent, Child>;
}): CrudChildHandlers => ({
  create: (request, params) =>
    config.surface.parent(request, params, (parent, body, session) =>
      config.reader(body, (text) => config.create(parent, text, session)),
    ),
  delete: config.surface.confirmedDelete(
    config.textOf,
    config.label,
    (parent, child) => config.destroy(parent, child),
  ),
  update: config.surface.textUpdate(
    config.reader,
    (parent, child, text, session) =>
      config.update(parent, child, text, session),
  ),
});

/** One text-named child's domain writes and its parent response. */
type TextChildWrites<Parent, Child extends { id: number }> = TextChildMutations<
  Parent,
  Child
> & {
  respond: ParentRowResponder;
  /** A refusal that depends on the parent, before the add. */
  refuseAdd?: (parent: Parent) => Response | null;
};

/** Build a text-named child's three routes from its domain writes. */
export const childTextConfig = <
  Parent extends { id: number },
  Child extends { id: number },
>(
  surface: ApiChildSurface<Parent, Child>,
  label: string,
  reader: RequiredTextReader,
  textOf: (child: Child) => string,
  writes: TextChildWrites<Parent, Child>,
): CrudChildHandlers => {
  const { add, refuseAdd, remove, rename, respond } = writes;
  return childTextHandlers({
    create: async (parent, text, session) => {
      const refusal = refuseAdd?.(parent);
      if (refusal) return refusal;
      await add(parent, text);
      return respond(parent.id, session, 201);
    },
    destroy: async (parent, child) => {
      await remove(parent, child);
    },
    label,
    reader,
    surface,
    textOf,
    update: async (parent, child, text, session) => {
      await rename(parent, child, text);
      return respond(parent.id, session);
    },
  });
};

/** Any child map declared on an admin API resource. */
type ChildMap = Record<string, AdminApiChild>;

/** A record whose API entry declares one or more nested child surfaces. */
type RecordWithChildren<Parent, Children extends ChildMap> = RecordSurface & {
  readonly api: AdminApiResource & { readonly children: Children };
  readonly loadAfterWrite: LoadAfterWriteCommand<Parent>;
};

/** One child surface declared on a record's API entry. Its parent label,
 *  primary-pinned parent read, route params, and role policy all come from
 *  the record. */
export const recordChildSurface = <
  Parent,
  Child extends { id: number },
  Children extends ChildMap,
>(
  record: RecordWithChildren<Parent, Children>,
  childKey: keyof Children & string,
  childLabel: string,
  childrenOf: (parent: Parent) => readonly Child[],
): ApiChildSurface<Parent, Child> =>
  apiChildSurface({
    childIdParam: record.api.children[childKey].idParam,
    childLabel,
    childrenOf,
    lookup: record.loadAfterWrite,
    parentIdParam: adminApiIdParam(record.api.label, record.api.idParam),
    parentLabel: record.api.label,
    policy: recordJsonPolicy(record.list),
  });

/** Build a text-named child's JSON API handlers directly from its parent
 *  record, ready to pass to `recordApi`'s `childHandlers`. The child list is
 *  read from the parent row under `childKey`. */
export const recordTextChild = <
  ChildKey extends keyof Children & string,
  Child extends { id: number; text: string },
  Parent extends { id: number } & Record<ChildKey, readonly Child[]>,
  Children extends ChildMap,
>(
  record: RecordWithChildren<Parent, Children>,
  childKey: ChildKey,
  config: {
    childLabel: string;
    confirmLabel: string;
    reader?: RequiredTextReader;
    refuseAdd?: (parent: Parent) => Response | null;
    writes: TextChildMutations<Parent, Child>;
  },
): ((respond: ParentRowResponder) => CrudChildHandlers) => {
  const surface = recordChildSurface<Parent, Child, Children>(
    record,
    childKey,
    config.childLabel,
    (parent) => parent[childKey],
  );
  return (respond) =>
    childTextConfig(
      surface,
      config.confirmLabel,
      config.reader ?? withRequiredText,
      (child) => child.text,
      {
        ...config.writes,
        ...(config.refuseAdd ? { refuseAdd: config.refuseAdd } : {}),
        respond,
      },
    );
};
