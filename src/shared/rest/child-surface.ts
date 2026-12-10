/** Admin API writes for attribute options and question answers. */
import { verifyIdentifierOrJsonError } from "#routes/admin/confirmation.ts";
import { apiErrorResponse } from "#routes/api/cors.ts";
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
  type EntityHandler,
  type RequiredTextReader,
  withApiEntity,
  withRequiredText,
} from "#shared/rest/crud-parsers.ts";
import type {
  LoadAfterWriteCommand,
  RecordSurface,
} from "#shared/rest/record.ts";
import { recordJsonPolicy } from "#shared/rest/record-api.ts";

/** A record whose API entry declares one or more nested child surfaces. */
type RecordWithChildren<Parent, Key extends string> = RecordSurface & {
  readonly api: AdminApiResource & {
    readonly children: Record<Key, AdminApiChild>;
  };
  readonly loadAfterWrite: LoadAfterWriteCommand<Parent>;
};

/** Build a text-named child's JSON API handlers directly from its parent
 *  record, ready to pass to `recordApi`'s `childHandlers`. The child list is
 *  read from the parent row under `childKey`. */
export const recordTextChild = <
  ChildKey extends string,
  Child extends { id: number; text: string },
  Parent extends { id: number } & Record<ChildKey, readonly Child[]>,
>(
  record: RecordWithChildren<Parent, ChildKey>,
  childKey: ChildKey,
  config: {
    childLabel: string;
    confirmLabel: string;
    reader?: RequiredTextReader;
    refuseAdd?: (parent: Parent) => Response | null;
    writes: TextChildMutations<Parent, Child>;
  },
): ((respond: ParentRowResponder) => CrudChildHandlers) => {
  const parentParam = adminApiIdParam(record.api.label, record.api.idParam);
  const childParam = record.api.children[childKey].idParam;
  const policy = recordJsonPolicy(record.list);
  const readText = config.reader ?? withRequiredText;
  const { add, remove, rename } = config.writes;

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
        const childId = params[childParam];
        const child = parent[childKey].find((row) => row.id === childId);
        return child
          ? run(parent, child, session, body)
          : apiErrorResponse(`${config.childLabel} not found`, 404);
      });

  return (respond) => ({
    create: (request, params) =>
      withParent(request, params, (parent, session, body) =>
        readText(body, async (text) => {
          const refusal = config.refuseAdd?.(parent);
          if (refusal) return refusal;
          await add(parent, text);
          return respond(parent.id, session, 201);
        }),
      ),
    delete: withChild(async (parent, child, _session, body) => {
      const error = verifyIdentifierOrJsonError(
        child.text,
        body.confirm_identifier,
        config.confirmLabel,
      );
      if (error) return apiErrorResponse(error);
      await remove(parent, child);
      return jsonResponse({ status: "ok" });
    }),
    update: withChild((parent, child, session, body) =>
      readText(body, async (text) => {
        await rename(parent, child, text);
        return respond(parent.id, session);
      }),
    ),
  });
};
