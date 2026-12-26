/**
 * Shared write helpers and admin HTML CRUD routes for ordered text children
 * (attribute options and question answers). Both child resources keep an
 * ordered list under a parent record, log every change, and serve the same
 * add, edit, confirmed-delete, and reorder routes.
 */

import { logActivity } from "#db/activity-log.ts";
import type { TxScope } from "#db/client.ts";
import {
  insertScopedOrderedRow,
  type OrderedCollection,
} from "#db/ordered-collection.ts";
import {
  type NewRecord,
  type RecordChanges,
  recordsOf,
} from "#db/record-table.ts";
import type { TableHandle, TableWithId } from "#db/select/tables.ts";
import { t } from "#i18n";
import {
  createVerifiedFormRoute,
  verifiedDelete,
} from "#routes/admin/confirmation.ts";
import { formPolicyFor, pageGuardFor } from "#routes/auth.ts";
import {
  createEntityHandler,
  type IdRouteHandler,
  orNotFound,
  throughParent,
} from "#routes/entity.ts";
import {
  errorRedirect,
  htmlResponse,
  notFoundResponse,
  redirect,
} from "#routes/response.ts";
import { adminDestinationAt } from "#shared/admin-surface.ts";
import {
  createAuthedFormRoute,
  type FormValidator,
} from "#shared/app-forms.ts";
import { getFlash } from "#shared/flash-context.ts";
import type { FormParams } from "#shared/form-data.ts";
import type {
  IdRow,
  OrderedListSpec,
  RowParams,
} from "#shared/ordered-list.ts";
import {
  type OrderedListRoutes,
  type OrderedListStore,
  orderedListRoutes,
} from "#shared/ordered-list-routes.ts";
import type { ParamsRoute } from "#shared/response-steps.ts";
import type { TextChildMutations } from "#shared/rest/crud-api-types.ts";
import type { LoadAfterWriteCommand } from "#shared/rest/record-contract.ts";
import { fillRoutePattern } from "#shared/route-pattern.ts";
import type { AdminSession } from "#types";

/** Any child row with an id and editable text. */
type TextChildRow = IdRow & { text: string };

/** The shared domain writes of one ordered text child, called by both the
 *  HTML routes and the JSON API routes. */
export type OrderedTextChildWrites<
  Parent extends IdRow,
  Child extends TextChildRow,
  Patch extends { text: string } = { text: string },
> = TextChildMutations<Parent, Child> & {
  update: (parent: Parent, child: Child, patch: Patch) => Promise<boolean>;
};

/** Build the add, update/rename, and delete writes for one ordered text child
 *  with matching activity-log lines. */
export const orderedTextChildWrites = <
  Name extends TableWithId,
  Parent extends IdRow,
  Child extends TextChildRow,
>(config: {
  deleteRow: (id: number) => Promise<boolean>;
  noun: string;
  order: OrderedCollection<"id", string>;
  parentRef: (parent: Parent) => string;
  scopeColumn: keyof NewRecord<Name> & string;
  table: TableHandle<Name>;
}): OrderedTextChildWrites<
  Parent,
  Child,
  RecordChanges<Name> & { text: string }
> => {
  const insertRow = insertScopedOrderedRow(config.table, config.order);
  const tableRecords = recordsOf(config.table);
  const log = (
    text: string,
    verb: string,
    parent: Parent,
    transaction?: TxScope,
  ) =>
    logActivity(
      `${config.noun} '${text}' ${verb} ${config.parentRef(parent)}`,
      undefined,
      undefined,
      transaction,
    );
  const update = async (
    parent: Parent,
    child: Child,
    patch: RecordChanges<Name> & { text: string },
  ): Promise<boolean> => {
    if ((await tableRecords.update(child.id, patch)) === null) return false;
    await log(patch.text, "updated in", parent);
    return true;
  };
  return {
    add: async (parent, text) => {
      const row = Object.fromEntries([
        [config.scopeColumn, parent.id],
        ["text", text],
      ]) as NewRecord<Name>;
      await insertRow(parent.id, row, (tx) =>
        log(text, "added to", parent, tx),
      );
    },
    remove: async (parent, child) => {
      if (!(await config.deleteRow(child.id))) return false;
      await log(child.text, "deleted from", parent);
      return true;
    },
    rename: (parent, child, text) =>
      update(parent, child, { text } as RecordChanges<Name> & { text: string }),
    update,
  };
};

/** One loaded parent-and-child pair handed to child HTML handlers. */
export type ChildRouteContext<Parent, Child> = {
  child: Child;
  parent: Parent;
};

/** Custom edit save step for a child whose edit page carries fields beyond
 *  text. Return a refusal response to abort, or undefined after saving. */
type ChildEditSave<Parent, Child> = (args: {
  child: Child;
  editPath: string;
  form: FormParams;
  parent: Parent;
  text: string;
}) => Promise<Response | undefined>;

/** A two-param ordered child row path under an `:id` parent. */
type ChildRowPath = `${string}/:id/${string}/:${string}`;

/** The parent collection path formed by stripping the trailing child id param. */
type CollectionPath<RowPath extends ChildRowPath> =
  RowPath extends `${infer Prefix}/:id/${infer Segment}/:${string}`
    ? `${Prefix}/:id/${Segment}`
    : never;

/** The seven standard HTML routes of one ordered text child, typed by path. */
export type OrderedChildRoutes<RowPath extends ChildRowPath> = {
  readonly [K in
    | `GET ${RowPath}/delete`
    | `GET ${RowPath}/edit`
    | `POST ${RowPath}/delete`
    | `POST ${RowPath}/edit`]: ParamsRoute<RowParams<RowPath>>;
} & {
  readonly [K in `POST ${CollectionPath<RowPath>}`]: IdRouteHandler;
} & OrderedListRoutes<RowPath>;

/** Build the add, edit, delete, and reorder HTML routes for one ordered text
 *  child. Also returns its entity handler and edit-path helper for sibling
 *  routes. */
export const orderedTextChildRoutes = <
  RowPath extends ChildRowPath,
  Parent extends IdRow,
  Child extends TextChildRow,
>(config: {
  childrenOf: (parent: Parent) => readonly Child[];
  form: FormValidator<{ text: string }>;
  list: OrderedListSpec<string, RowPath, IdRow, number>;
  /** Shared catalog key prefix for `_added`, `_deleted`, `_label`, `_updated`. */
  messagePrefix: string;
  onEdit?: ChildEditSave<Parent, Child>;
  order: OrderedCollection<"id", string>;
  parent: { readonly loadAfterWrite: LoadAfterWriteCommand<Parent> };
  refuseAdd?: (parent: Parent) => string | null;
  renderDelete: (
    context: { parent: Parent; row: Child },
    session: AdminSession,
    error: string | undefined,
  ) => string;
  renderEdit: (
    parent: Parent,
    child: Child,
    session: AdminSession,
    error: string | undefined,
  ) => string | Promise<string>;
  writes: Pick<
    OrderedTextChildWrites<Parent, Child>,
    "add" | "remove" | "rename"
  >;
}) => {
  type Params = RowParams<RowPath>;
  type Context = ChildRouteContext<Parent, Child>;

  // A replica can miss a new child or still include a deleted one.
  const { loadAfterWrite } = config.parent;
  const { rowPath } = config.list;
  const collectionPath = rowPath.slice(0, rowPath.lastIndexOf("/"));
  const deletePattern = `${rowPath}/delete`;
  const editPattern = `${rowPath}/edit`;

  const parentPath = (id: number): string =>
    config.list.listPathFor({ id } as Params);

  const childActionPath =
    (suffix: string) =>
    (params: Params): string => {
      const values: Record<string, unknown> = params;
      return `${fillRoutePattern(rowPath, (name) => values[name])}/${suffix}`;
    };

  const editPath = childActionPath("edit");
  const deletePath = childActionPath("delete");

  const loadContext = (params: Params) =>
    throughParent(
      loadAfterWrite(config.list.parentOf(params)),
      (parent): Context | null => {
        const childId = config.list.keyOf(params);
        const child = config
          .childrenOf(parent)
          .find((row) => row.id === childId);
        return child ? { child, parent } : null;
      },
    );

  const entity = createEntityHandler<Params, Context>(loadContext);

  const { add, remove, rename } = config.writes;
  const { messagePrefix } = config;
  const handleAdd = createAuthedFormRoute<{ text: string }, { id: number }>({
    auth: formPolicyFor(adminDestinationAt(collectionPath)),
    form: config.form,
    onInvalid: ({ error, params }) =>
      errorRedirect(parentPath(params.id), error),
    onValid: ({ params, values: { text } }) =>
      orNotFound(loadAfterWrite(params.id), async (parent) => {
        const refusal = config.refuseAdd?.(parent);
        if (refusal) return errorRedirect(parentPath(parent.id), refusal);
        await add(parent, text);
        return redirect(
          parentPath(parent.id),
          t(`${messagePrefix}_added`),
          true,
        );
      }),
  });

  const handleDeleteGet = entity(
    pageGuardFor(adminDestinationAt(deletePattern)),
  )(({ child, parent }, session) =>
    htmlResponse(
      config.renderDelete({ parent, row: child }, session, getFlash().error),
    ),
  );

  const handleEditGet = entity(pageGuardFor(adminDestinationAt(editPattern)))(
    async ({ child, parent }, session) =>
      htmlResponse(
        await config.renderEdit(parent, child, session, getFlash().error),
      ),
  );

  const handleDeletePost = createVerifiedFormRoute<Params, Context>({
    actionLabel: "deletion",
    auth: formPolicyFor(adminDestinationAt(deletePattern)),
    identifier: ({ child }) => child.text,
    identifierLabel: () => t(`${messagePrefix}_label`),
    loadContext,
    mismatchRedirect: (_context, params) => deletePath(params),
    onConfirm: verifiedDelete(
      ({ child, parent }) => remove(parent, child),
      ({ parent }) => parentPath(parent.id),
      () => t(`${messagePrefix}_deleted`),
    ),
  });

  const handleEditPost = createAuthedFormRoute<
    { text: string },
    Params,
    Context
  >({
    auth: formPolicyFor(adminDestinationAt(editPattern)),
    form: config.form,
    loadContext,
    onInvalid: ({ error, params }) => errorRedirect(editPath(params), error),
    onValid: async ({ context: { child, parent }, form, params, values }) => {
      if (config.onEdit) {
        const failure = await config.onEdit({
          child,
          editPath: editPath(params),
          form,
          parent,
          text: values.text,
        });
        if (failure) return failure;
      } else if (!(await rename(parent, child, values.text))) {
        return notFoundResponse();
      }
      return redirect(
        parentPath(parent.id),
        t(`${messagePrefix}_updated`),
        true,
      );
    },
  });

  const orderRoutes = orderedListRoutes<RowPath, IdRow, number>(config.list, {
    order: config.order,
    rows: async (parentId: number) => {
      const parent = await loadAfterWrite(parentId);
      return parent ? config.childrenOf(parent) : null;
    },
  } as OrderedListStore<RowPath, IdRow>);

  const routes = {
    [`GET ${deletePattern}`]: handleDeleteGet,
    [`GET ${editPattern}`]: handleEditGet,
    [`POST ${collectionPath}`]: handleAdd,
    [`POST ${deletePattern}`]: handleDeletePost,
    [`POST ${editPattern}`]: handleEditPost,
    ...orderRoutes,
  } as OrderedChildRoutes<RowPath>;

  return { editPath, entity, routes };
};
