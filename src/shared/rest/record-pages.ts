/**
 * The HTML page routes for one admin record: the standard routes over the
 * record's single write path, keyed by the paths its surface declares.
 *
 * A record module supplies its form, its renderers, and its confirmation
 * words. The audience and the save landing come from the admin surface, so the
 * roles are written once, in `admin-surface/areas.ts`.
 */

import { t } from "#i18n";
import {
  confirmedDeleteRoutes,
  createConfirmedHandlers,
  type FormGuard,
} from "#routes/admin/confirmation.ts";
import type { EditErrorRenderer } from "#routes/admin/entity-write-tab.ts";
import {
  declaredPathOrNull,
  type PagePaths,
  pageRoutes,
  type RouteTable,
} from "#routes/admin/route-tables.ts";
import { type AuthSession, authPage, type SessionGuard } from "#routes/auth.ts";
import type { IdRouteHandler } from "#routes/entity.ts";
import { errorRedirect, notFoundResponse, redirect } from "#routes/response.ts";
import { formGuardAt, pageGuardAt } from "#routes/route-gates.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { adminDestination, afterSavePath } from "#shared/admin-surface.ts";
import { getFlash } from "#shared/flash-context.ts";
import type { FormParams } from "#shared/form-data.ts";
import type { FormSchema } from "#shared/forms/definition.ts";
import { checkedValues } from "#shared/forms/validation.ts";
import type { ResponseHandler } from "#shared/response-steps.ts";
import type {
  AdminRecord,
  DeleteVerdict,
  FullRowOf,
  InputOf,
  ListRowOf,
  LoadCommand,
  RecordShape,
  RecordSurface,
  StateOf,
  WritePlan,
  WriteVerdict,
} from "#shared/rest/record.ts";
import { pageFailureResponse } from "#shared/rest/record-failure.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { AdminSession } from "#types";

/** The form facts a page config carries, split out so the parser does not
 *  depend on the renderers. */
type FormInputConfig<CreateValues, EditValues, Input> = {
  form?: FormSchema<CreateValues>;
  /** The edit form, when an edit carries fields a create does not. */
  editForm?: FormSchema<EditValues>;
  /** Convert the validated form values into the record's input. `form` rides
   * along for a field the static schema cannot declare, such as a per-member
   * package price keyed by listing id. */
  toInput?: (values: CreateValues, form: FormParams) => Input | Promise<Input>;
  /** The edit conversion, when an edit builds its input differently from a
   * create (an auto-generated slug becomes a submitted one). */
  toEditInput?: (
    values: EditValues,
    form: FormParams,
  ) => Input | Promise<Input>;
  /** Cross-field form validation, before `toInput`. */
  validateValues?: (values: CreateValues | EditValues) => string | null;
  /** Raw-form validation, before the schema parses it. */
  validateForm?: (form: FormParams) => string | null;
  /** Mutate the form before validation (demo overrides). */
  preprocessForm?: (form: FormParams) => void;
};

/** One record's delete-page render. */
type RenderDelete<Shape extends RecordShape> = (
  row: FullRowOf<Shape>,
  session: AdminSession,
  error?: string,
  /** True when the record blocks the delete of this row. */
  blocked?: boolean,
) => string | Promise<string>;

/** One record's list-page render. */
type RenderList<Shape extends RecordShape, Extra extends unknown[] = []> = (
  rows: ListRowOf<Shape>[],
  session: AdminSession,
  successMessage?: string,
  ...extra: Extra
) => string | Promise<string>;

/** The override for the page where a save lands. */
type PagePathConfig = {
  /** The page a save lands on, when the destination table cannot name it (a
   * content record saves back to its Edit tab). */
  savePath?: (id: number) => string;
};

/** The page-door facts a record supplies: its renderers, its form, and its
 * confirmation words. `CreateValues` and `EditValues` are separate because an
 * edit form carries a field a create form does not (the group slug). */
export type RecordPagesConfig<
  Shape extends RecordShape,
  CreateValues,
  EditValues = CreateValues,
  DeleteInput = undefined,
> = FormInputConfig<CreateValues, EditValues, InputOf<Shape>> &
  PagePathConfig & {
    renderDelete?: RenderDelete<Shape>;
    renderList?: RenderList<Shape>;
    /** List-page render when the page also reads the incoming request. */
    renderListRequest?: RenderList<Shape, [request: Request]>;
    renderNew?: (
      session: AdminSession,
      error?: string,
    ) => string | Promise<string>;
    /** Render a rejected create on a page that keeps the submitted values. */
    renderCreateError?: (
      session: AdminSession,
      form: FormParams,
      message: string,
    ) => Response | Promise<Response>;
    /** The noun the flash messages use ("Holiday created"), when it is not the
     * record's activity name. */
    singular?: string;
    /** Render a rejected edit in place. Keep the submitted values. */
    renderEditError?: EditErrorRenderer;
    /** The side writes an edit commits with its row, read from the edit form.
     * A create form never reaches them. */
    editPlan?: (
      form: FormParams,
    ) =>
      | WritePlan<undefined, StateOf<Shape>, InputOf<Shape>, FullRowOf<Shape>>
      | Promise<
          WritePlan<undefined, StateOf<Shape>, InputOf<Shape>, FullRowOf<Shape>>
        >;
    /** The display name the confirmation must match. Defaults to the record's
     * display name. A page whose input cannot carry newlines uses the flattened
     * form, which is what the operator can type. */
    identifier?: (row: FullRowOf<Shape>) => string;
    /** The page an update lands on, when it differs from the create landing. */
    updateSavePath?: (id: number) => string;
    /** A pre-render delete guard, shown on the confirmation page. */
    deleteGuard?: (row: FullRowOf<Shape>, id: number) => Promise<string | null>;
    /** Skip the pre-POST guard run when the delete command re-checks inside its
     *  own write transaction. */
    deleteGuardInTx?: true;
    /** The choice the delete command reads from the submitted form. */
    deleteInput?: (form: FormParams) => DeleteInput;
    /** Custom 404 response when a delete target does not exist. */
    deleteOnNotFound?: (
      id: number,
      session: AuthSession,
    ) => Response | Promise<Response>;
    /** Pre-validation before loading a delete target (for example, self-delete). */
    deletePreValidate?: (
      id: number,
      session: AuthSession,
    ) => Response | null | Promise<Response | null>;
    /** The page a delete lands on, when it is not the collection list. */
    deleteSuccessPath?: string;
    /** The flash a delete answers, when it is not "<singular> deleted". */
    deleteSuccessMessage?: string;
  };

/** The gates the six standard routes run, each from the route it guards. */
type RecordGates = {
  create: FormGuard<AuthSession>;
  delete: SessionGuard<AuthSession>;
  deleteForm: FormGuard<AuthSession>;
  edit: FormGuard<AuthSession> | null;
  list: SessionGuard<AuthSession>;
  new: SessionGuard<AuthSession> | null;
};

const recordGates = (
  listPath: string,
  newPath: string | null,
  editPath: string | null,
  deletePath: string,
): RecordGates => ({
  create: formGuardAt(listPath),
  delete: pageGuardAt(deletePath),
  deleteForm: formGuardAt(deletePath),
  edit: editPath === null ? null : formGuardAt(editPath),
  list: pageGuardAt(listPath),
  new: newPath === null ? null : pageGuardAt(newPath),
});

/** Run the form's own checks, then convert the values to the record's input.
 * The record's one rule runs inside the record's write command. */
const parseFormInput = async <CreateValues, EditValues, Input>(
  config: FormInputConfig<CreateValues, EditValues, Input>,
  form: FormParams,
  edit: boolean,
): Promise<Result<Input>> => {
  config.preprocessForm?.(form);
  const formError = config.validateForm?.(form);
  if (formError) return errorResult(formError);
  if (edit && config.editForm !== undefined) {
    const parsed = checkedValues(
      config.editForm.validate(form),
      config.validateValues,
    );
    if (!parsed.ok) return parsed;
    if (config.toEditInput !== undefined) {
      return okResult(await config.toEditInput(parsed.value, form));
    }
    if (config.toInput === undefined) {
      throw new Error("The record page declares no edit input mapper");
    }
    return okResult(await config.toInput(parsed.value as never, form));
  }
  if (config.form === undefined || config.toInput === undefined) {
    throw new Error("The record page declares no form");
  }
  const parsed = checkedValues(
    config.form.validate(form),
    config.validateValues,
  );
  return parsed.ok
    ? okResult(await config.toInput(parsed.value, form))
    : parsed;
};

/** The refusal answer for a rejected write, or null for a written row. */
const refusalOf = <Row extends { id: number }>(
  verdict: WriteVerdict<Row>,
): string | null => (verdict.kind === "refused" ? verdict.message : null);

const deleteFailure = async (
  verdict: DeleteVerdict,
  deletePath: string,
): Promise<Response | null> =>
  verdict.kind === "deleted"
    ? null
    : await pageFailureResponse(verdict, deletePath);

/** The paths one record's page bundle serves, resolved from the surface. */
type ResolvedPaths = PagePaths & {
  createErrorPath: string;
  savePath: (id: number) => string;
};

const resolvePagePaths = (
  record: RecordSurface,
  afterSave: string | undefined,
  config: PagePathConfig,
): ResolvedPaths => {
  const listPath = adminDestination(record.list).pattern;
  const newPath = declaredPathOrNull(`${listPath}/new`);
  return {
    createErrorPath: newPath ?? listPath,
    deletePath: adminDestination(record.deleteDestination).pattern,
    editPath: declaredPathOrNull(`${listPath}/:id/edit`),
    listPath,
    newPath,
    savePath: (id) =>
      config.savePath?.(id) ??
      afterSavePath(
        adminDestination(record.list),
        record.list,
        id,
        afterSave as AdminDestinationId | undefined,
      ),
  };
};

/** The label of the name a delete confirmation asks for. A record with no
 * confirmation page declares none. */
const confirmLabelOf = (key: string | undefined): string | (() => string) =>
  key === undefined ? "" : () => t(key);

/** Bind a record read to the session the page route hands it. */
export const loadWithSession =
  <FullRow>(load: LoadCommand<FullRow>) =>
  (id: number, session: AuthSession): Promise<FullRow | null> =>
    load(id, { session });

/** Build the list GET handler when a page config supplies a list renderer. */
const listRouteFor = <Shape extends RecordShape>(
  record: AdminRecord<Shape>,
  guard: SessionGuard<AuthSession>,
  renderList?: RenderList<Shape>,
  renderListRequest?: RenderList<Shape, [request: Request]>,
): ((request: Request) => Promise<Response>) | null => {
  if (renderListRequest) {
    return authPage(guard)(async (session, request) =>
      renderListRequest(
        await record.getAll({ session }),
        session,
        getFlash().success,
        request,
      ),
    );
  }
  if (renderList) {
    return authPage(guard)(async (session) =>
      renderList(await record.getAll({ session }), session, getFlash().success),
    );
  }
  return null;
};

/** The delete-page options `deleteHandlersFor` reads from a page config. */
type DeletePageConfig<Shape extends RecordShape, DeleteInput> = Pick<
  RecordPagesConfig<Shape, never, never, DeleteInput>,
  | "deleteGuard"
  | "deleteGuardInTx"
  | "deleteInput"
  | "deleteOnNotFound"
  | "deletePreValidate"
  | "deleteSuccessMessage"
  | "deleteSuccessPath"
  | "identifier"
  | "renderDelete"
>;

/** Build the confirmed-delete handler pair for one record's pages. */
const deleteHandlersFor = <Shape extends RecordShape, DeleteInput>(
  record: AdminRecord<Shape>,
  config: DeletePageConfig<Shape, DeleteInput>,
  auth: RecordGates,
  paths: Pick<ResolvedPaths, "deletePath" | "listPath">,
  singular: string,
) =>
  createConfirmedHandlers<FullRowOf<Shape>, AuthSession>({
    auth: { requireSession: auth.delete, withForm: auth.deleteForm },
    guardError: async (row: FullRowOf<Shape>, id: number) =>
      record.deleteBlock?.(row) ??
      (await config.deleteGuard?.(row, id)) ??
      null,
    ...(config.deleteGuardInTx ? { guardInTx: true } : {}),
    identifier: (row: FullRowOf<Shape>) =>
      config.identifier ? config.identifier(row) : record.nameOf(row),
    identifierLabel: confirmLabelOf(record.nameLabel),
    load: loadWithSession(record.load),
    onConfirm: async (_row, id, session, form) => {
      const verdict = await record.remove(
        id,
        config.deleteInput ? config.deleteInput(form) : undefined,
        { session },
      );
      const failure = await deleteFailure(
        verdict,
        paths.deletePath.replace(/:[^/]+/, String(id)),
      );
      return failure ?? undefined;
    },
    ...(config.deleteOnNotFound ? { onNotFound: config.deleteOnNotFound } : {}),
    path: paths.deletePath,
    ...(config.deletePreValidate
      ? { preValidate: config.deletePreValidate }
      : {}),
    render: (row, session, error) =>
      config.renderDelete?.(
        row,
        session,
        error,
        record.deleteBlock !== undefined && record.deleteBlock(row) !== null,
      ) ?? "",
    successMessage: config.deleteSuccessMessage ?? `${singular} deleted`,
    successRedirect: config.deleteSuccessPath ?? paths.listPath,
  });

/** Build the standard HTML routes for one record, keyed by the paths its
 * surface declares. A route is served when its page exists and the config
 * gives it a handler: a list renderer, a create form, a new-page renderer. */
export const recordPages = <
  Shape extends RecordShape,
  CreateValues,
  EditValues = CreateValues,
  DeleteInput = undefined,
>(
  record: AdminRecord<Shape>,
  config: RecordPagesConfig<Shape, CreateValues, EditValues, DeleteInput>,
): RouteTable => {
  const listRoute = adminDestination(record.list);
  const singular = config.singular ?? record.activityName;
  const paths = resolvePagePaths(
    record,
    record.saveLanding ?? (listRoute.afterSave as string | undefined),
    config,
  );
  const { createErrorPath, deletePath, editPath, listPath, newPath, savePath } =
    paths;
  const auth = recordGates(listPath, newPath, editPath, deletePath);

  const listGet = listRouteFor(
    record,
    auth.list,
    config.renderList,
    config.renderListRequest,
  );

  const { renderNew } = config;
  const newGet =
    auth.new === null || renderNew === undefined
      ? null
      : authPage(auth.new)((session) => renderNew(session, getFlash().error));

  /** Parse one submitted form, then run the handler or answer its error. */
  const runParsedForm = async (
    form: FormParams,
    edit: boolean,
    onError: ResponseHandler<[message: string]>,
    run: ResponseHandler<[input: InputOf<Shape>]>,
  ): Promise<Response> => {
    const parsed = await parseFormInput(config, form, edit);
    return parsed.ok ? run(parsed.value) : onError(parsed.error);
  };

  const createSubmit = (request: Request): Promise<Response> =>
    auth.create(request, (session, form) => {
      const rejectCreate = (message: string): Response | Promise<Response> =>
        config.renderCreateError === undefined
          ? errorRedirect(createErrorPath, message)
          : config.renderCreateError(session, form, message);
      return runParsedForm(form, false, rejectCreate, async (input) => {
        const verdict = await record.create(input, undefined, { session });
        const refusal = refusalOf(verdict);
        if (refusal !== null) return rejectCreate(refusal);
        return verdict.kind === "written"
          ? redirect(savePath(verdict.row.id), `${singular} created`, true)
          : notFoundResponse();
      });
    });

  const rejectEdit = (
    editPath: string,
    id: number,
    session: AuthSession,
    form: FormParams,
    message: string,
  ): Response | Promise<Response> =>
    config.renderEditError
      ? config.renderEditError(id, session, form, message)
      : errorRedirect(editPath.replace(/:[^/]+/, String(id)), message);

  const editVerdict = (
    editPath: string,
    verdict: WriteVerdict<FullRowOf<Shape>>,
    id: number,
    session: AuthSession,
    form: FormParams,
  ): Response | Promise<Response> => {
    if (verdict.kind === "refused") {
      return rejectEdit(editPath, id, session, form, verdict.message);
    }
    if (verdict.kind === "not-found") return notFoundResponse();
    return redirect(
      (config.updateSavePath ?? savePath)(verdict.row.id),
      `${singular} updated`,
      true,
    );
  };

  const editAuth = auth.edit;
  const editPost: IdRouteHandler | null =
    editPath === null || editAuth === null
      ? null
      : (request, { id }) =>
          editAuth(request, (session, form) =>
            runParsedForm(
              form,
              true,
              (message) => rejectEdit(editPath, id, session, form, message),
              async (input) =>
                editVerdict(
                  editPath,
                  await record.update(
                    id,
                    input,
                    await config.editPlan?.(form),
                    { session },
                  ),
                  id,
                  session,
                  form,
                ),
            ),
          );

  const confirmedDelete = deleteHandlersFor(
    record,
    config,
    auth,
    paths,
    singular,
  );

  return pageRoutes(paths, {
    createPost: config.form === undefined ? null : createSubmit,
    ...confirmedDeleteRoutes(confirmedDelete),
    editPost,
    listGet,
    newGet,
  });
};
